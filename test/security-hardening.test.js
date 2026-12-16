'use strict';
// Security hardening batch (IT Genius review): server-side PayPal verification, customer
// sign-in/sign-up rate limits, full CSP + Permissions-Policy, admin HttpOnly cookie + CSRF,
// Stripe session lookup tied to the shopper, and Cache-Control on static files.
const { describe, it, before, after, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { adminTokenFrom } = require('./helpers/admin-login');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcg-hardening-'));
const P = (f) => path.join(tmpDir, f);
fs.writeFileSync(P('products.json'), JSON.stringify([
  { id: 'hard-card', title: 'Hardening test card', price_gbp: 4, stock: 50, condition: 'Near mint', category: 'Trading cards', image: '/images/tauros-ar.svg' },
  { id: 'last-one', title: 'Only one left', price_gbp: 10, stock: 1, condition: 'Near mint', category: 'Trading cards', image: '/images/tauros-ar.svg' },
]));
process.env.PRODUCTS_FILE = P('products.json');
process.env.SETTINGS_FILE = P('settings.json');
process.env.ORDERS_FILE = P('orders.json');
process.env.COSTS_FILE = P('costs.json');
process.env.CUSTOMERS_FILE = P('customers.json');
process.env.ADMIN_PASSWORD = 'owner-secret';
for (const k of ['GITHUB_TOKEN', 'STRIPE_SECRET_KEY', 'STRIPE_PUBLISHABLE_KEY', 'PAYPAL_CLIENT_ID', 'PAYPAL_CLIENT_SECRET', 'PAYPAL_ENV', 'BASE_URL', 'ROYALMAIL_API_KEY', 'GMAIL_USER', 'GMAIL_APP_PASSWORD']) delete process.env[k];
if (process.env.NODE_ENV === 'production') delete process.env.NODE_ENV;

// ---- fake PayPal REST API (sandbox host); real calls are refused ----
const realFetch = global.fetch;
const pp = { orders: new Map(), calls: [], failNext: null };
const jsonRes = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'Content-Type': 'application/json' } });
function paypalOrder(id, status, value, currency = 'GBP') {
  pp.orders.set(id, { id, status, value, currency });
}
function paypalBody(o) {
  const amount = { currency_code: o.currency, value: o.value };
  const unit = { amount };
  if (o.status === 'COMPLETED') unit.payments = { captures: [{ id: 'CAP-' + o.id, status: 'COMPLETED', amount }] };
  return { id: o.id, status: o.status, purchase_units: [unit] };
}
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (/paypal\.com/.test(u)) {
    if (!u.startsWith('https://api-m.sandbox.paypal.com/')) throw new Error('tests must never call live PayPal: ' + u);
    pp.calls.push({ url: u, method: opts.method || 'GET', headers: opts.headers || {} });
    if (pp.failNext) { const f = pp.failNext; pp.failNext = null; return jsonRes({ name: 'INTERNAL', message: 'secret internal detail' }, f); }
    if (u.endsWith('/v1/oauth2/token')) return jsonRes({ access_token: 'A21-test', expires_in: 3600 });
    const m = u.match(/\/v2\/checkout\/orders\/([^/]+)(\/capture)?$/);
    const o = m && pp.orders.get(decodeURIComponent(m[1]));
    if (!o) return jsonRes({ name: 'RESOURCE_NOT_FOUND' }, 404);
    if (m[2]) {
      if (o.status === 'COMPLETED') return jsonRes({ name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] }, 422);
      o.status = 'COMPLETED';
    }
    return jsonRes(paypalBody(o));
  }
  return realFetch(url, opts);
};

// ---- fake Stripe ----
const payments = require('../server/payments');
const STRIPE = new Map();
let stripeFail = null;
let nextStripe = 1;
payments.getStripe = () => ({
  checkout: { sessions: {
    create: async (params) => {
      if (stripeFail) throw new Error(stripeFail);
      const id = `cs_test_hard${String(nextStripe++).padStart(4, '0')}`;
      STRIPE.set(id, { id, payment_status: 'unpaid', amount_total: 690, currency: 'gbp', metadata: params.metadata, client_reference_id: params.client_reference_id });
      return { id, url: `https://checkout.stripe.test/${id}` };
    },
    retrieve: async (id) => {
      if (stripeFail) throw new Error(stripeFail);
      const s = STRIPE.get(id);
      if (!s) throw new Error(`No such checkout.session: '${id}'; a similar object exists in live mode (request req_123)`);
      return s;
    },
  } },
});

const app = require('../server/index');
const productStore = require('../server/products-store');
const settingsStore = require('../server/settings-store');
const ordersStore = require('../server/orders-store');
const paypal = require('../server/paypal');
const rateLimit = require('../server/rate-limit');
const securityHeaders = require('../server/security-headers');

const BUYER = { email: 'hard@example.com', address: { name: 'Misty Waterflower', line1: '1 Cerulean Gym', town: 'Cardiff', postcode: 'CF10 1AA' } };
let server, base;
before(async () => {
  settingsStore.reset();
  productStore.reset();
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server.close();
  global.fetch = realFetch;
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

let ipCounter = 10;
const freshIp = () => `203.0.113.${ipCounter++}`;

async function call(method, url, body, opts = {}) {
  const headers = { 'Content-Type': 'application/json', 'X-Forwarded-For': opts.ip || '198.51.100.1', ...(opts.headers || {}) };
  if (opts.shopper) headers['x-session-token'] = opts.shopper;
  if (opts.cookie) headers.Cookie = opts.cookie;
  const res = await realFetch(base + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  const m = (res.headers.get('set-cookie') || '').match(/session=([^;]+)/);
  return { status: res.status, data, text, headers: res.headers, session: m && decodeURIComponent(m[1]) };
}
const stockOf = (id) => productStore.get().find((p) => p.id === id).stock;
async function basket(productId = 'hard-card', qty = 1) {
  const s = (await call('GET', '/api/cart')).session;
  assert.equal((await call('POST', '/api/cart/add', { productId, qty }, { shopper: s })).status, 200);
  return s;
}
async function quoteTotal(s) {
  return (await call('GET', '/api/checkout/quote', null, { shopper: s })).data.total.toFixed(2);
}
const record = (s, paypalOrderId, extra = {}) => call('POST', '/api/checkout/paypal/record', { ...BUYER, paypalOrderId, ...extra }, { shopper: s });

// ------------------------------------------------------------------------------------------------
describe('1. PayPal: the server confirms the payment with PayPal before recording it', () => {
  beforeEach(() => {
    process.env.PAYPAL_CLIENT_ID = 'pp-client';
    process.env.PAYPAL_CLIENT_SECRET = 'pp-secret';
    pp.calls.length = 0; pp.failNext = null; paypal._reset();
  });
  afterEach(() => { delete process.env.PAYPAL_CLIENT_ID; delete process.env.PAYPAL_CLIENT_SECRET; delete process.env.PAYPAL_ENV; });

  it('APPROVED order for the right amount: captured on the server (idempotency key), recorded once', async () => {
    const s = await basket('hard-card', 2);
    const before = stockOf('hard-card');
    paypalOrder('PP-OK-0001', 'APPROVED', await quoteTotal(s));
    const r = await record(s, 'PP-OK-0001');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.data.order.id, 'PP-OK-0001');
    assert.equal(r.data.order.demo, false);
    assert.equal(r.data.order.payment_ref, 'CAP-PP-OK-0001');
    assert.equal(stockOf('hard-card'), before - 2);
    const capture = pp.calls.find((c) => c.url.endsWith('/capture'));
    assert.ok(capture, 'captured by the server');
    assert.equal(capture.headers['PayPal-Request-Id'], 'capture-PP-OK-0001');
    assert.ok(pp.calls.every((c) => !c.url.includes('api-m.paypal.com')), 'sandbox unless PAYPAL_ENV=live');
    const saved = ordersStore.find('PP-OK-0001');
    assert.equal(saved.amount_paid, Number(r.data.order.total));
    // retry from the same browser (double click / network blip): same order, no second stock take or capture
    pp.calls.length = 0;
    const again = await record(s, 'PP-OK-0001');
    assert.equal(again.status, 200);
    assert.equal(again.data.order.id, 'PP-OK-0001');
    assert.equal(stockOf('hard-card'), before - 2);
    assert.equal(pp.calls.length, 0);
    // someone else replaying the PayPal order id gets nothing back
    const other = await basket();
    const replay = await record(other, 'PP-OK-0001');
    assert.equal(replay.status, 400);
    assert.equal(replay.data.order, undefined);
  });

  it('two requests at the same moment record one order and take the stock once', async () => {
    const s = await basket('hard-card', 1);
    const before = stockOf('hard-card');
    paypalOrder('PP-PAR-0001', 'APPROVED', await quoteTotal(s));
    const [a, b] = await Promise.all([record(s, 'PP-PAR-0001'), record(s, 'PP-PAR-0001')]);
    assert.equal(a.status, 200); assert.equal(b.status, 200);
    assert.equal(a.data.order.id, b.data.order.id);
    assert.equal(stockOf('hard-card'), before - 1);
    assert.equal(pp.calls.filter((c) => c.url.endsWith('/capture')).length, 1);
    assert.equal(ordersStore.all().filter((o) => o.id === 'PP-PAR-0001').length, 1);
  });

  it('wrong amount on an APPROVED order: 400, never captured, no stock taken, basket kept', async () => {
    const s = await basket();
    const before = stockOf('hard-card');
    paypalOrder('PP-LOW-0001', 'APPROVED', '0.01');
    const r = await record(s, 'PP-LOW-0001');
    assert.equal(r.status, 400);
    assert.match(r.data.error, /could not confirm your PayPal payment/i);
    assert.equal(pp.calls.filter((c) => c.url.endsWith('/capture')).length, 0);
    assert.equal(stockOf('hard-card'), before);
    assert.ok(!ordersStore.find('PP-LOW-0001'));
    assert.equal((await call('GET', '/api/cart', null, { shopper: s })).data.count, 1);
  });

  it('already captured (COMPLETED) but for a different amount or currency: 400, not recorded', async () => {
    const s = await basket();
    const total = await quoteTotal(s);
    paypalOrder('PP-CAP-LOW1', 'COMPLETED', (Number(total) - 1).toFixed(2));
    assert.equal((await record(s, 'PP-CAP-LOW1')).status, 400);
    paypalOrder('PP-CAP-USD1', 'COMPLETED', total, 'USD');
    assert.equal((await record(s, 'PP-CAP-USD1')).status, 400);
    assert.ok(!ordersStore.find('PP-CAP-LOW1'));
    assert.ok(!ordersStore.find('PP-CAP-USD1'));
    // the right amount, captured by an older checkout page, is still accepted
    paypalOrder('PP-CAP-OK01', 'COMPLETED', total);
    const ok = await record(s, 'PP-CAP-OK01');
    assert.equal(ok.status, 200, ok.text);
    assert.equal(pp.calls.filter((c) => c.url.endsWith('/capture')).length, 0);
  });

  it('not approved / unknown / malformed order ids and PayPal errors: 400 with a generic message', async () => {
    const s = await basket();
    paypalOrder('PP-CREATED1', 'CREATED', await quoteTotal(s));
    for (const id of ['PP-CREATED1', 'PP-MISSING1', '../../v1/x', 'x']) {
      const r = await record(s, id);
      assert.equal(r.status, 400, id);
      assert.match(r.data.error, /could not confirm your PayPal payment/i, id);
    }
    pp.failNext = 500;
    const r = await record(s, 'PP-CREATED1');
    assert.equal(r.status, 400);
    assert.ok(!r.text.includes('secret internal detail'));
    assert.equal((await call('GET', '/api/cart', null, { shopper: s })).data.count, 1);
  });

  it('refuses (no capture) when the card sold out after the PayPal window opened', async () => {
    const s = await basket('last-one', 1);
    paypalOrder('PP-SOLD-001', 'APPROVED', await quoteTotal(s));
    const other = await basket('last-one', 1);
    paypalOrder('PP-SOLD-002', 'APPROVED', await quoteTotal(other));
    assert.equal((await record(other, 'PP-SOLD-002')).status, 200);
    pp.calls.length = 0;
    const r = await record(s, 'PP-SOLD-001');
    assert.equal(r.status, 409);
    assert.equal(pp.calls.filter((c) => c.url.endsWith('/capture')).length, 0);
    assert.equal(stockOf('last-one'), 0);
  });

  it('PAYPAL_CLIENT_SECRET missing: PayPal orders are refused (cannot be confirmed)', async () => {
    delete process.env.PAYPAL_CLIENT_SECRET;
    const s = await basket();
    paypalOrder('PP-NOSEC-01', 'APPROVED', await quoteTotal(s));
    assert.equal((await record(s, 'PP-NOSEC-01')).status, 400);
    assert.equal(pp.calls.length, 0);
  });

  it('PAYPAL_ENV=live uses the live API host', () => {
    process.env.PAYPAL_ENV = 'live';
    assert.equal(paypal.apiBase(), 'https://api-m.paypal.com');
    delete process.env.PAYPAL_ENV;
    assert.equal(paypal.apiBase(), 'https://api-m.sandbox.paypal.com');
  });

  it('checkout page no longer captures in the browser', () => {
    const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'checkout.js'), 'utf8');
    assert.doesNotMatch(js, /actions\.order\.capture\(/);
  });
});

// ------------------------------------------------------------------------------------------------
describe('2. customer sign-in / sign-up rate limit (5 per IP per 15 minutes)', () => {
  it('6th sign-in attempt from one IP gets 429 with a friendly JSON message; other IPs are fine', async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'wrong-password' }, { ip });
      assert.equal(r.status, 401, `attempt ${i + 1}`);
    }
    const blocked = await call('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'wrong-password' }, { ip });
    assert.equal(blocked.status, 429);
    assert.match(blocked.data.error, /15 minutes/);
    assert.ok(Number(blocked.headers.get('retry-after')) > 800);
    assert.equal((await call('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'x' }, { ip: freshIp() })).status, 401);
  });

  it('sign-up is limited the same way, counted separately from sign-in', async () => {
    const ip = freshIp();
    for (let i = 0; i < 5; i++) {
      const r = await call('POST', '/api/auth/register', { email: `rl${i}-${Date.now()}@example.com`, password: 'a-good-password-123', name: 'RL' }, { ip });
      assert.ok([200, 400].includes(r.status), `attempt ${i + 1}: ${r.status}`);
    }
    const blocked = await call('POST', '/api/auth/register', { email: `rl-x-${Date.now()}@example.com`, password: 'a-good-password-123', name: 'RL' }, { ip });
    assert.equal(blocked.status, 429);
    assert.equal(typeof blocked.data.error, 'string');
    assert.equal((await call('POST', '/api/auth/login', { email: 'nobody@example.com', password: 'x' }, { ip })).status, 401);
  });

  it('the window resets after 15 minutes (limiter unit test)', () => {
    const lim = rateLimit.createLimiter({ windowMs: 50, max: 1, message: 'slow down' });
    const res = () => ({ code: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
    let passed = 0;
    lim({ ip: '1.1.1.1' }, res(), () => passed++);
    const r2 = res(); lim({ ip: '1.1.1.1' }, r2, () => passed++);
    assert.equal(passed, 1); assert.equal(r2.code, 429);
    const realNow = Date.now; Date.now = () => realNow() + 100;
    try { lim({ ip: '1.1.1.1' }, res(), () => passed++); } finally { Date.now = realNow; }
    assert.equal(passed, 2);
    assert.equal(rateLimit.AUTH_MAX, 5);
    assert.equal(rateLimit.AUTH_WINDOW_MS, 15 * 60 * 1000);
  });
});

// ------------------------------------------------------------------------------------------------
describe('3. Content-Security-Policy, Permissions-Policy and no inline code', () => {
  const PAGES = ['/', '/cart.html', '/checkout', '/track', '/success.html', '/contact', '/faq', '/privacy', '/terms', '/admin'];
  it('every page sends the full CSP and Permissions-Policy', async () => {
    for (const url of PAGES) {
      const r = await call('GET', url);
      const csp = r.headers.get('content-security-policy');
      for (const part of ["default-src 'self'", "script-src 'self' https://js.stripe.com", 'frame-src https://js.stripe.com https://hooks.stripe.com',
        "connect-src 'self' https://api.stripe.com", "img-src 'self' data: blob: https:", "style-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'self'"]) {
        assert.ok(csp.includes(part), `${url}: missing ${part} in ${csp}`);
      }
      assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/, url);
      assert.equal(r.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()', url);
    }
  });

  it('adds the PayPal SDK origins only when PayPal is configured', () => {
    assert.doesNotMatch(securityHeaders.contentSecurityPolicy({}), /paypal/);
    const csp = securityHeaders.contentSecurityPolicy({ PAYPAL_CLIENT_ID: 'x' });
    assert.match(csp, /script-src [^;]*https:\/\/www\.paypal\.com/);
    assert.match(csp, /frame-src [^;]*https:\/\/www\.sandbox\.paypal\.com/);
  });

  it('no inline <script>, inline event handlers or style attributes in any page (raw and rendered)', async () => {
    const dir = path.join(__dirname, '..', 'public');
    const check = (html, label) => {
      for (const tag of html.match(/<script\b[^>]*>/g) || []) assert.match(tag, /\ssrc=|type="application\/ld\+json"/, `${label}: inline script ${tag}`);
      assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=\s*["']/i, `${label}: inline event handler`);
      assert.doesNotMatch(html, /<[^>]+\sstyle\s*=\s*["']/i, `${label}: style attribute`);
      assert.doesNotMatch(html, /<style[\s>]/i, `${label}: <style> block`);
    };
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.html'))) check(fs.readFileSync(path.join(dir, f), 'utf8'), f);
    for (const url of PAGES) check((await call('GET', url)).text, url);
  });
});

// ------------------------------------------------------------------------------------------------
describe('4. admin: HttpOnly cookie + CSRF token, no token for page JavaScript', () => {
  let cookie, csrf;
  before(async () => {
    const r = await call('POST', '/api/admin/login', { password: 'owner-secret' }, { ip: freshIp() });
    assert.equal(r.status, 200);
    assert.equal(r.data.token, undefined, 'session token never in the JSON reply');
    assert.match(r.data.csrf, /^[0-9a-f]{48}$/);
    const sc = r.headers.get('set-cookie');
    assert.match(sc, /admin=[0-9a-f]+/);
    assert.match(sc, /HttpOnly/);
    assert.match(sc, /SameSite=Strict/);
    assert.match(sc, /Path=\/api\/admin/);
    assert.doesNotMatch(sc, /Secure/, 'not Secure on plain http in development');
    cookie = `admin=${adminTokenFrom(r.headers)}`;
    csrf = r.data.csrf;
  });

  it('cookie alone is enough to read; /session gives the CSRF token back after a reload', async () => {
    assert.equal((await call('GET', '/api/admin/products', null, { cookie })).status, 200);
    const s = await call('GET', '/api/admin/session', null, { cookie });
    assert.equal(s.status, 200);
    assert.equal(s.data.csrf, csrf);
    assert.equal((await call('GET', '/api/admin/session')).status, 401);
  });

  it('changes need the matching X-CSRF-Token header', async () => {
    const body = { id: 'csrf-card', title: 'CSRF card', price_gbp: 1, stock: 1, image: '/images/tauros-ar.svg' };
    assert.equal((await call('POST', '/api/admin/products', body, { cookie })).status, 403);
    assert.equal((await call('POST', '/api/admin/products', body, { cookie, headers: { 'X-CSRF-Token': 'f'.repeat(48) } })).status, 403);
    assert.equal(productStore.get().find((p) => p.id === 'csrf-card'), undefined);
    const ok = await call('POST', '/api/admin/products', body, { cookie, headers: { 'X-CSRF-Token': csrf } });
    assert.equal(ok.status, 200, ok.text);
    assert.equal((await call('DELETE', '/api/admin/products/csrf-card', null, { cookie, headers: { 'X-CSRF-Token': csrf } })).status, 200);
  });

  it('Secure flag in production', async () => {
    process.env.NODE_ENV = 'production';
    try {
      const r = await call('POST', '/api/admin/login', { password: 'owner-secret' }, { ip: freshIp() });
      assert.match(r.headers.get('set-cookie'), /;\s*Secure/);
    } finally { delete process.env.NODE_ENV; }
  });

  it('logout clears the cookie and ends the session', async () => {
    const r = await call('POST', '/api/admin/login', { password: 'owner-secret' }, { ip: freshIp() });
    const c = `admin=${adminTokenFrom(r.headers)}`;
    const out = await call('POST', '/api/admin/logout', null, { cookie: c });
    assert.equal(out.status, 200);
    assert.match(out.headers.get('set-cookie'), /admin=;.*Max-Age=0/);
    assert.match(out.headers.get('set-cookie'), /HttpOnly/);
    assert.equal((await call('GET', '/api/admin/products', null, { cookie: c })).status, 401);
  });

  it('admin page scripts no longer keep the token in sessionStorage or send it as a header', () => {
    const dir = path.join(__dirname, '..', 'public', 'js');
    for (const f of fs.readdirSync(dir).filter((x) => x.startsWith('admin'))) {
      const js = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.doesNotMatch(js, /sessionStorage\.setItem\(\s*'adminToken'/, f);
      assert.doesNotMatch(js, /Authorization/, f);
    }
    assert.match(fs.readFileSync(path.join(dir, 'admin.js'), 'utf8'), /'X-CSRF-Token'/);
  });
});

// ------------------------------------------------------------------------------------------------
describe('5. Stripe session lookup only for the shopper who started it', () => {
  beforeEach(() => { process.env.STRIPE_SECRET_KEY = 'sk_test_fake'; process.env.STRIPE_PUBLISHABLE_KEY = 'pk_test_fake'; stripeFail = null; });
  afterEach(() => { delete process.env.STRIPE_SECRET_KEY; delete process.env.STRIPE_PUBLISHABLE_KEY; stripeFail = null; });

  async function startStripe() {
    const s = await basket();
    const r = await call('POST', '/api/checkout/stripe', BUYER, { shopper: s });
    assert.equal(r.status, 200, r.text);
    return { s, id: r.data.id };
  }

  it('owner gets the status; another shopper or a made-up id gets a generic 404', async () => {
    const { s, id } = await startStripe();
    const mine = await call('GET', `/api/checkout/stripe/session/${id}`, null, { shopper: s });
    assert.equal(mine.status, 200);
    assert.equal(mine.data.status, 'unpaid');
    const stranger = (await call('GET', '/api/cart')).session;
    const theirs = await call('GET', `/api/checkout/stripe/session/${id}`, null, { shopper: stranger });
    assert.equal(theirs.status, 404);
    assert.deepEqual(theirs.data, { error: 'Order not found' });
    const fake = await call('GET', '/api/checkout/stripe/session/cs_test_doesnotexist', null, { shopper: s });
    assert.equal(fake.status, 404);
    assert.ok(!fake.text.includes('similar object'), 'no Stripe error details');
    assert.equal((await call('GET', '/api/checkout/stripe/session/not-a-session', null, { shopper: s })).status, 404);
  });

  it('a paid session found by a stranger is not recorded or returned (no order token leak)', async () => {
    const { id } = await startStripe();
    STRIPE.get(id).payment_status = 'paid';
    const stranger = (await call('GET', '/api/cart')).session;
    const r = await call('GET', `/api/checkout/stripe/session/${id}`, null, { shopper: stranger });
    assert.equal(r.status, 404);
    assert.equal(r.data.token, undefined);
  });

  it('still works after a server restart: the browser\'s session cookie matches client_reference_id', async () => {
    const oldCookie = crypto.randomUUID(); // not known to this server process any more
    const id = 'cs_test_restart0001';
    STRIPE.set(id, { id, payment_status: 'unpaid', amount_total: 690, currency: 'gbp', metadata: {},
      client_reference_id: 'sess_' + crypto.createHash('sha256').update(oldCookie).digest('hex').slice(0, 40) });
    const r = await call('GET', `/api/checkout/stripe/session/${id}`, null, { cookie: `session=${oldCookie}` });
    assert.equal(r.status, 200);
    const wrong = await call('GET', `/api/checkout/stripe/session/${id}`, null, { cookie: `session=${crypto.randomUUID()}` });
    assert.equal(wrong.status, 404);
  });

  it('client_reference_id is a hash, never the session cookie itself; Stripe errors are not shown', async () => {
    const { s, id } = await startStripe();
    const ref = STRIPE.get(id).client_reference_id;
    assert.match(ref, /^sess_[0-9a-f]{40}$/);
    assert.ok(!ref.includes(s));
    stripeFail = 'Invalid API Key provided: sk_test_****fake';
    const s2 = await basket();
    const r = await call('POST', '/api/checkout/stripe', BUYER, { shopper: s2 });
    assert.equal(r.status, 500);
    assert.ok(!r.text.includes('API Key'));
  });
});

// ------------------------------------------------------------------------------------------------
describe('6. Cache-Control on static files', () => {
  it('CSS/JS 1 hour, images/fonts 1 day, HTML always revalidated', async () => {
    assert.equal((await call('GET', '/css/styles.css')).headers.get('cache-control'), 'public, max-age=3600');
    assert.equal((await call('GET', '/js/app.js')).headers.get('cache-control'), 'public, max-age=3600');
    assert.equal((await call('GET', '/images/tauros-ar.svg')).headers.get('cache-control'), 'public, max-age=86400');
    assert.equal((await call('GET', '/fonts/luckiest-guy-latin.woff2')).headers.get('cache-control'), 'public, max-age=86400');
    assert.equal((await call('GET', '/')).headers.get('cache-control'), 'no-cache');
    assert.equal((await call('GET', '/contact')).headers.get('cache-control'), 'no-cache');
    assert.equal((await call('GET', '/robots.txt')).headers.get('cache-control'), 'public, max-age=0');
  });
});
