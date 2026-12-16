'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const dotenv = require('dotenv');

dotenv.config({ path: path.join(__dirname, '..', '.env') });

const {
  emptyCart,
  addToCart,
  setQty,
  removeFromCart,
  enrichCart,
} = require('./cart');
const auth = require('./auth');
const payments = require('./payments');
const {
  paymentMode,
  createStripeCheckoutSession,
  buildStripeLineItems,
  createDemoOrder,
  orderMetadata,
  orderFromSessionMetadata,
} = payments;
const postage = require('./postage');
const paypal = require('./paypal');
const securityHeaders = require('./security-headers');
const { loginLimiter, registerLimiter } = require('./rate-limit');

const PORT = Number(process.env.PORT) || 3847;
const BASE_URL = process.env.BASE_URL || `http://localhost:${PORT}`;
const SESSIONS = new Map(); // token -> { userId, cart, createdAt }

const productStore = require('./products-store');
const admin = require('./admin');
const settingsStore = require('./settings-store');
const reviews = require('./reviews');
const securityStore = require('./security-store');
const royalmail = require('./royalmail');
const emails = require('./emails');
const ledger = require('./ledger');
const refunds = require('./refunds');
const PENDING_STRIPE = new Map(); // stripe session id -> { items, email, userId, done }

function stockError(res, problems, products, cart) {
  return res.status(409).json({
    error: problems.map((p) => p.error).join('; '),
    problems,
    cart: enrich(cart, products),
  });
}

/** Cart with server-calculated Royal Mail postage + order total (never trusts the browser). */
function enrich(cart, products) {
  return enrichCart(cart, products, settingsStore.get().postage);
}

/**
 * Email + UK delivery address sent by the checkout page. Logged-in users can leave the email
 * blank (their account email is used). Returns { email, address } or { error, field }.
 */
function checkoutDetails(req, user) {
  const body = req.body || {};
  const email = String(body.email || (user && user.email) || '').trim().slice(0, 120);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Enter your email address so we can send the receipt and tracking number', field: 'email' };
  const a = postage.validateAddress(body.address);
  if (a.error) return a;
  return { email, address: a.address, marketing_opt_in: body.marketing_opt_in === true };
}

function detailsError(res, d) {
  return res.status(400).json({ error: d.error, field: d.field });
}

/** Postage fields stored on every order record. */
function orderPostage(enriched) {
  const q = enriched.postage;
  return {
    postage: { service: q.service, band: q.band, amount: q.amount, free: q.free },
    total: q.total,
  };
}

function cartLines(enriched) {
  return enriched.items.map((l) => ({ productId: l.productId, qty: l.qty }));
}

function loadProducts() {
  return productStore.get();
}

const ordersStore = require('./orders-store');
const customerOrders = require('./customer-orders');

/**
 * Save an order: copies each item's cost price (admin only, never shown to shoppers) onto the
 * order lines so profit stays the same even if the cost price is edited later, then stores the
 * order in the private orders repo (or the local file as a fallback).
 */
async function saveOrder(order) {
  const items = (order.items || []).map((l) => ({ ...l, cost_gbp: ordersStore.getCost(l.productId) }));
  const history = order.history || [{ at: order.createdAt || new Date().toISOString(), event: 'Paid', note: order.demo ? 'demo order — not sent to Royal Mail' : order.method || undefined }];
  const r = await ordersStore.add({ ...customerOrders.identity(), ...(ordersStore.find(order.id) || {}), ...order, items, history });
  // eBay/Vinted-style postage: paid, non-demo orders go to Royal Mail Click & Drop in the background
  // (never delays or breaks the checkout; failures are retried and shown in admin).
  royalmail.onOrderPaid(r.order);
  // Order confirmation email (Gmail): background, once per order, skipped for demo orders; never throws.
  emails.onOrderPaid(r.order);
  // Accounting ledger: sale / postage / estimated fee entries (real orders only, posted once per order).
  if (!r.order.demo && r.order.status === 'paid') ledger.recordSale(r.order, (settingsStore.get().fees) || undefined);
  return r.order;
}

/** Products as shown to shoppers: no cost prices. */
function publicProduct(p) {
  const { cost_gbp, ...rest } = p; // eslint-disable-line no-unused-vars
  return rest;
}

function getSession(req) {
  const token =
    (req.headers['x-session-token'] && String(req.headers['x-session-token'])) ||
    (req.cookies && req.cookies.session) ||
    null;
  if (token && SESSIONS.has(token)) {
    return { token, data: SESSIONS.get(token) };
  }
  const newToken = crypto.randomUUID();
  const data = { userId: null, cart: emptyCart(), createdAt: Date.now() };
  SESSIONS.set(newToken, data);
  return { token: newToken, data };
}

function parseCookies(req, _res, next) {
  const header = req.headers.cookie || '';
  req.cookies = {};
  header.split(';').forEach((part) => {
    const [k, ...rest] = part.trim().split('=');
    if (k) req.cookies[k] = decodeURIComponent(rest.join('=') || '');
  });
  next();
}

function setSessionCookie(res, token) {
  const secure = process.env.NODE_ENV === 'production' || (process.env.BASE_URL || '').startsWith('https') ? '; Secure' : '';
  res.setHeader(
    'Set-Cookie',
    `session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`
  );
}

/** Stripe client_reference_id for a checkout: a hash of the shopper's session cookie (never the cookie itself). */
function stripeOwnerRef(sessionToken) {
  return 'sess_' + crypto.createHash('sha256').update(String(sessionToken || '')).digest('hex').slice(0, 40);
}

/**
 * Did THIS browser start that Stripe checkout? Yes if the session id is remembered in its shop
 * session, or (after a server restart wiped the in-memory sessions) if the session cookie it still
 * sends hashes to the checkout's client_reference_id.
 */
function ownsStripeSession(req, session) {
  if ((req.session.stripeSessions || []).includes(session.id)) return true;
  const presented = (req.headers['x-session-token'] && String(req.headers['x-session-token'])) || (req.cookies && req.cookies.session) || '';
  if (!presented || !session.client_reference_id) return false;
  const a = Buffer.from(stripeOwnerRef(presented));
  const b = Buffer.from(String(session.client_reference_id));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---------------- Stripe: record a paid Checkout Session exactly once ----------------
const STRIPE_RECORDING = new Map(); // stripe session id -> in-flight recording promise

/**
 * Record a paid Stripe Checkout Session as an order. Used by BOTH the success page and the
 * webhook, so it is idempotent on the session id: whichever arrives first records the order and
 * takes the stock; the other one finds the existing order and does nothing.
 * Order details come from the in-memory checkout (same server process) or, failing that, from the
 * session metadata written at checkout — so no browser cookie is needed.
 * Returns { recorded: true|false, order|null, reason? }.
 */
function recordStripeSession(session, source) {
  if (!session || !session.id) return Promise.resolve({ recorded: false, order: null, reason: 'no session' });
  if (session.payment_status !== 'paid') return Promise.resolve({ recorded: false, order: null, reason: 'not paid' });
  const existing = ordersStore.find(session.id);
  if (existing) return Promise.resolve({ recorded: false, order: existing, reason: 'already recorded' });
  if (STRIPE_RECORDING.has(session.id)) {
    return STRIPE_RECORDING.get(session.id).then((r) => ({ ...r, recorded: false, reason: 'already recorded' }));
  }
  const work = (async () => {
    const pending = PENDING_STRIPE.get(session.id);
    const data = pending || orderFromSessionMetadata(session, loadProducts());
    if (!data) {
      console.error(`Stripe session ${session.id} is paid but has no order details (no metadata) — check the Stripe dashboard`);
      return { recorded: false, order: null, reason: 'no order details' };
    }
    // Paid already, so take whatever stock is left and flag any shortfall for the owner.
    const taken = await productStore.decrementStock(cartLines(data.enriched), `stripe ${session.id}`);
    const details = session.customer_details || {};
    const order = await saveOrder({
      id: session.id,
      status: 'paid',
      demo: false,
      stock_conflict: !taken.ok,
      method: 'stripe',
      marketing_opt_in: data.marketing_opt_in === true || session.metadata?.marketing_opt_in === '1',
      email: data.email || session.customer_email || details.email || null,
      userId: data.userId || null,
      items: data.enriched.items,
      subtotal: data.enriched.subtotal,
      ...(data.enriched.postage ? orderPostage(data.enriched) : { postage: null, total: data.enriched.subtotal }),
      amount_paid: session.amount_total != null ? session.amount_total / 100 : null,
      // Stripe payment id: needed to refund the payment later (stripe.refunds.create) and to match refunds made in the Stripe dashboard.
      stripe_payment_intent: (typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent && session.payment_intent.id) || null,
      payment_ref: (typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent && session.payment_intent.id) || null,
      shipping_address: data.address || null,
      currency: 'GBP',
      stockProblems: taken.problems,
      recorded_by: source,
      createdAt: new Date().toISOString(),
    });
    if (pending) pending.done = true;
    return { recorded: true, order };
  })();
  STRIPE_RECORDING.set(session.id, work);
  // Once saved, ordersStore.find() takes over; on failure allow a retry (e.g. Stripe resends the webhook).
  work.then((r) => { if (!r.recorded) STRIPE_RECORDING.delete(session.id); }, () => STRIPE_RECORDING.delete(session.id));
  return work;
}

const STRIPE_WEBHOOK_EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded'];

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  if ((process.env.BASE_URL || BASE_URL).startsWith('https')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});
// Content-Security-Policy + Permissions-Policy (server/security-headers.js)
app.use(securityHeaders.headers);
// Stripe webhook: needs the RAW body for the signature check, so it is registered before express.json.
app.post('/api/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return res.status(503).json({ error: 'Stripe webhook not configured (set STRIPE_WEBHOOK_SECRET)' });
  let event;
  try {
    const sig = req.headers['stripe-signature'];
    if (!sig) throw new Error('Missing Stripe-Signature header');
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.from('');
    event = payments.getStripe().webhooks.constructEvent(body, sig, secret);
  } catch (err) {
    return res.status(400).json({ error: `Webhook signature check failed: ${err.message}` });
  }
  if (event.type === 'charge.refunded') {
    // A refund made in the Stripe dashboard (or elsewhere): record it on the order + ledger, once per Stripe refund id.
    try {
      const r = await refunds.handleChargeRefunded(event.data && event.data.object);
      return res.json({ received: true, refunds_recorded: r.recorded, orderId: r.orderId || null, reason: r.reason });
    } catch (err) {
      console.error('Stripe webhook: could not record refund', err);
      return res.status(500).json({ error: 'Could not record refund' }); // Stripe retries
    }
  }
  if (!STRIPE_WEBHOOK_EVENTS.includes(event.type)) return res.json({ received: true, ignored: event.type });
  const session = event.data && event.data.object;
  if (!session || session.payment_status !== 'paid') {
    return res.json({ received: true, recorded: false, reason: 'not paid yet' });
  }
  try {
    const r = await recordStripeSession(session, 'webhook');
    res.json({ received: true, recorded: r.recorded, reason: r.reason, orderId: r.order ? r.order.id : null });
  } catch (err) {
    console.error('Stripe webhook: could not record order', session.id, err);
    res.status(500).json({ error: 'Could not record order' }); // Stripe retries
  }
});
app.use(express.json({ limit: '5mb' }));
app.use(parseCookies); // before the admin router, which reads the HttpOnly admin cookie
app.use('/api/admin', admin.router);
app.get('/admin', (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin.html')));
// Banner: local file, else fetched from the GitHub repo after a restart.
app.get('/images/banner.jpg', (req, res, next) => require('./images').serveBanner(req, res, next));
app.get('/images/background.jpg', (req, res, next) => require('./images').serveBackground(req, res, next));
// Shop logo (+ favicon regenerated from it): same local-then-repo logic.
app.get('/images/logo.png', (req, res, next) => require('./images').serveLogo(req, res, next));
app.get('/images/logo.gif', (req, res, next) => require('./images').serveLogoGif(req, res, next));
app.get('/favicon.png', (req, res, next) => require('./images').serveFavicon(req, res, next));
// Animated GIF uploads of the same two images (kept as GIF so they stay animated).
app.get('/images/banner.gif', (req, res, next) => require('./images').serveBannerGif(req, res, next));
app.get('/images/background.gif', (req, res, next) => require('./images').serveBackgroundGif(req, res, next));
// /cart is not a page of its own: send it to /cart.html.
app.get('/cart', (_req, res) => res.redirect(301, '/cart.html'));
// /checkout with nothing in the (server-held) cart: back to the cart page instead of a £0.00 form.
app.get(['/checkout', '/checkout.html'], (req, res, next) => {
  const tok = (req.headers['x-session-token'] && String(req.headers['x-session-token'])) || (req.cookies && req.cookies.session) || null;
  const data = tok ? SESSIONS.get(tok) : null;
  if (data && data.cart && Array.isArray(data.cart.items) && data.cart.items.length) return next();
  res.redirect(302, '/cart.html');
});
// Customer pages: HTML with the current banner / background / logo already filled in.
app.use(require('./page-render').handler);
app.use(express.static(path.join(__dirname, '..', 'public'), { setHeaders: securityHeaders.staticCacheControl }));
// Uploaded photos: local disk (UPLOADS_DIR or public/uploads), then GitHub fallback after a restart.
const images = require('./images');
app.use('/uploads', express.static(images.uploadsDir(), { maxAge: '1d' }));
app.get('/uploads/:file', images.serveFromGitHub);

app.use((req, res, next) => {
  const session = getSession(req);
  req.sessionToken = session.token;
  req.session = session.data;
  if (!req.cookies.session || req.cookies.session !== session.token) {
    setSessionCookie(res, session.token);
  }
  next();
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mode: paymentMode(process.env) });
});

app.get('/api/config', (req, res) => {
  const mode = paymentMode(process.env);
  const user = req.session.userId ? auth.findById(req.session.userId) : null;
  res.json({
    mode,
    user,
    baseUrl: BASE_URL,
  });
});

app.get('/api/settings', (_req, res) => {
  res.json(settingsStore.publicSettings());
});

// Customer reviews: GET summary + approved reviews, POST a new (pending) review. See server/reviews.js.
app.use('/api/reviews', reviews.publicRouter);
app.use('/api/customer-orders', customerOrders.router);

// Placeholder-art listings are left out of the public shop (see productStore.publicList).
app.get('/api/products', (_req, res) => {
  res.json(productStore.publicList(loadProducts()).map(publicProduct));
});

app.get('/api/products/:id', (req, res) => {
  const p = productStore.publicList(loadProducts()).find((x) => x.id === req.params.id);
  if (!p) return res.status(404).json({ error: 'Not found' });
  res.json(publicProduct(p));
});

app.get('/api/cart', (req, res) => {
  const products = loadProducts();
  const enriched = enrich(req.session.cart, products);
  enriched.problems = productStore.checkStock(cartLines(enriched));
  res.json(enriched);
});

app.post('/api/cart/add', (req, res) => {
  const products = loadProducts();
  const { productId, qty } = req.body || {};
  const result = addToCart(req.session.cart, productStore.publicList(products), productId, qty);
  if (!result.ok) return res.status(400).json({ error: result.error, cart: enrich(req.session.cart, products) });
  res.json(enrich(req.session.cart, products));
});

app.post('/api/cart/set-qty', (req, res) => {
  const products = loadProducts();
  const { productId, qty } = req.body || {};
  const result = setQty(req.session.cart, products, productId, qty);
  if (!result.ok) return res.status(400).json({ error: result.error, cart: enrich(req.session.cart, products) });
  res.json(enrich(req.session.cart, products));
});

app.post('/api/cart/remove', (req, res) => {
  const products = loadProducts();
  const { productId } = req.body || {};
  removeFromCart(req.session.cart, productId);
  res.json(enrich(req.session.cart, products));
});

app.post('/api/auth/register', registerLimiter, async (req, res) => {
  const { email, password, name } = req.body || {};
  const result = auth.register(email, password, name);
  if (!result.ok) return res.status(400).json({ error: result.error });
  req.session.userId = result.user.id;
  // wait for the private-repo save (never fails the sign-up: a failed save is retried from admin)
  try { await auth.whenSaved(); } catch { /* logged by the orders store */ }
  res.json({ user: result.user });
});

app.post('/api/auth/login', loginLimiter, (req, res) => {
  const { email, password } = req.body || {};
  const result = auth.login(email, password);
  if (!result.ok) return res.status(401).json({ error: result.error });
  req.session.userId = result.user.id;
  res.json({ user: result.user });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.userId = null;
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = req.session.userId ? auth.findById(req.session.userId) : null;
  res.json({ user });
});

app.post('/api/checkout/demo', async (req, res) => {
  if (!paymentMode(process.env).demo) {
    return res.status(403).json({ error: 'Demo checkout is turned off because card or PayPal payments are set up. Please pay in the usual way.' });
  }
  const products = loadProducts();
  const enriched = enrich(req.session.cart, products);
  if (!enriched.items.length) {
    return res.status(400).json({ error: 'Your cart is empty' });
  }
  const problems = productStore.checkStock(cartLines(enriched));
  if (problems.length) return stockError(res, problems, products, req.session.cart);
  const user = req.session.userId ? auth.findById(req.session.userId) : null;
  const details = checkoutDetails(req, user);
  if (details.error) return detailsError(res, details);
  const taken = await productStore.decrementStock(cartLines(enriched), 'demo order');
  if (!taken.ok) return stockError(res, taken.problems, products, req.session.cart);
  const order = createDemoOrder({
    enriched,
    method: (req.body && req.body.method) || 'demo',
    email: details.email,
    userId: user && user.id,
    address: details.address,
  });
  order.marketing_opt_in = details.marketing_opt_in;
  const saved = await saveOrder(order);
  req.session.cart = emptyCart();
  res.json({ order: { ...order, access_token: saved.access_token, order_number: saved.order_number } });
});

// Server-calculated totals for the checkout page and the PayPal button (amount never comes from the browser).
app.get('/api/checkout/quote', (req, res) => {
  const enriched = enrich(req.session.cart, loadProducts());
  res.json({ subtotal: enriched.subtotal, postage: enriched.postage, total: enriched.total, count: enriched.count });
});

app.post('/api/checkout/stripe', async (req, res) => {
  const mode = paymentMode(process.env);
  if (!mode.stripe) {
    return res.status(400).json({
      error: 'Stripe keys not configured. Use demo checkout or add STRIPE_SECRET_KEY and STRIPE_PUBLISHABLE_KEY.',
      demo: true,
    });
  }
  const products = loadProducts();
  const enriched = enrich(req.session.cart, products);
  if (!enriched.items.length) {
    return res.status(400).json({ error: 'Your cart is empty' });
  }
  const problems = productStore.checkStock(cartLines(enriched));
  if (problems.length) return stockError(res, problems, products, req.session.cart);
  const user = req.session.userId ? auth.findById(req.session.userId) : null;
  const details = checkoutDetails(req, user);
  if (details.error) return detailsError(res, details);
  try {
    const stripe = payments.getStripe();
    const email = details.email;
    const session = await createStripeCheckoutSession({
      stripe,
      lineItems: buildStripeLineItems(enriched),
      shipping: enriched.postage, // Royal Mail Tracked 48, calculated on the server
      address: details.address,
      successUrl: `${BASE_URL}/success.html?session_id={CHECKOUT_SESSION_ID}`,
      cancelUrl: `${BASE_URL}/checkout`,
      customerEmail: email,
      clientReferenceId: stripeOwnerRef(req.sessionToken),
      metadata: { ...(orderMetadata({ enriched, address: details.address, email, userId: user && user.id }) || {}), marketing_opt_in: details.marketing_opt_in ? '1' : '0' },
    });
    req.session.stripeSessions = [...(req.session.stripeSessions || []), session.id].slice(-20);
    PENDING_STRIPE.set(session.id, {
      enriched,
      email: email || null,
      address: details.address,
      userId: (user && user.id) || null,
      marketing_opt_in: details.marketing_opt_in,
      done: false,
    });
    res.json({ url: session.url, id: session.id });
  } catch (err) {
    console.error('Stripe error', err);
    res.status(500).json({ error: 'Card checkout could not be started. Please try again in a moment.' });
  }
});

// Order confirmation after the Stripe redirect: only for the shopper who started that checkout.
const STRIPE_SESSION_ID_RE = /^cs_(test|live)_[A-Za-z0-9_]{4,255}$/;
const STRIPE_NOT_FOUND = 'Order not found';
app.get('/api/checkout/stripe/session/:id', async (req, res) => {
  const mode = paymentMode(process.env);
  const id = String(req.params.id || '');
  if (!mode.stripe || !STRIPE_SESSION_ID_RE.test(id)) return res.status(404).json({ error: STRIPE_NOT_FOUND });
  try {
    const stripe = payments.getStripe();
    const session = await stripe.checkout.sessions.retrieve(id);
    if (!session || session.id !== id || !ownsStripeSession(req, session)) return res.status(404).json({ error: STRIPE_NOT_FOUND });
    if (session.payment_status === 'paid') {
      req.session.cart = emptyCart();
      await recordStripeSession(session, 'success page');
      const saved = ordersStore.find(session.id);
      if (saved && !saved.access_token) await ordersStore.update(saved.id, customerOrders.identity());
    }
    res.json({
      id: session.id,
      status: session.payment_status,
      amount_total: session.amount_total,
      currency: session.currency,
      ...(session.payment_status === 'paid' && ordersStore.find(session.id) ? { token: ordersStore.find(session.id).access_token } : {}),
    });
  } catch (err) {
    console.error('Stripe session lookup failed:', err && err.message);
    res.status(404).json({ error: STRIPE_NOT_FOUND });
  }
});

// PayPal: client-side SDK uses PAYPAL_CLIENT_ID; capture is simulated in demo,
// or client redirects. Server records order after client confirms.
// Pre-flight stock check used by the PayPal button before it opens the PayPal window.
app.get('/api/checkout/stock-check', (req, res) => {
  const products = loadProducts();
  const enriched = enrich(req.session.cart, products);
  const problems = productStore.checkStock(cartLines(enriched));
  if (problems.length) return stockError(res, problems, products, req.session.cart);
  res.json({ ok: true, subtotal: enriched.subtotal, postage: enriched.postage, total: enriched.total });
});

const PAYPAL_RECORDING = new Map(); // paypal order id -> in-flight recording promise
const PAYPAL_FAILED = 'We could not confirm your PayPal payment, so the order was not placed. If PayPal shows a payment, please contact us and we will sort it out.';

/** The order already saved for this PayPal order id, if THIS shopper session recorded it (safe retry). */
function ownPayPalOrder(req, id) {
  const saved = ordersStore.find(id);
  if (!saved) return null;
  return (req.session.paypalOrders || []).includes(id) ? saved : false;
}

app.post('/api/checkout/paypal/record', async (req, res) => {
  const mode = paymentMode(process.env);
  const paypalOrderId = req.body && req.body.paypalOrderId ? String(req.body.paypalOrderId) : '';
  const livePaid = Boolean(mode.paypal && paypalOrderId);
  if (livePaid) {
    if (!paypal.ORDER_ID_RE.test(paypalOrderId)) return res.status(400).json({ error: PAYPAL_FAILED });
    // Idempotent: a retry (double click, network blip) returns the order already recorded, never a second one.
    while (PAYPAL_RECORDING.has(paypalOrderId)) await PAYPAL_RECORDING.get(paypalOrderId);
    const own = ownPayPalOrder(req, paypalOrderId);
    if (own) return res.json({ order: { ...own, access_token: own.access_token, order_number: own.order_number } });
    if (own === false) return res.status(400).json({ error: PAYPAL_FAILED });
    // Hold a lock on this PayPal order id until it is saved, so a parallel retry waits and then
    // finds the saved order instead of taking the stock twice.
    let release;
    PAYPAL_RECORDING.set(paypalOrderId, new Promise((r) => { release = r; }));
    try {
      return await recordPayPal(req, res, mode, paypalOrderId, true);
    } finally {
      PAYPAL_RECORDING.delete(paypalOrderId);
      release();
    }
  }
  return recordPayPal(req, res, mode, '', false);
});

async function recordPayPal(req, res, mode, paypalOrderId, livePaid) {
  const products = loadProducts();
  const enriched = enrich(req.session.cart, products);
  if (!enriched.items.length) {
    return res.status(400).json({ error: 'Your cart is empty' });
  }
  if (!livePaid && !mode.demo) {
    return res.status(403).json({ error: 'Demo checkout is turned off because card or PayPal payments are set up. Please pay in the usual way.' });
  }
  if (!livePaid) {
    const problems = productStore.checkStock(cartLines(enriched));
    if (problems.length) return stockError(res, problems, products, req.session.cart);
  }
  const user = req.session.userId ? auth.findById(req.session.userId) : null;
  const details = checkoutDetails(req, user);
  if (details.error && !livePaid) return detailsError(res, details);
  let verified = null;
  if (livePaid) {
    // Never trust the browser: ask PayPal for the order, capture it here if it is only approved,
    // and record it only if it is COMPLETED for exactly the server-priced cart total in GBP.
    if (!paypal.configured()) {
      console.error('PayPal order', paypalOrderId, 'not recorded: set PAYPAL_CLIENT_SECRET (and PAYPAL_ENV=live for real payments) so the server can confirm PayPal payments');
      return res.status(400).json({ error: PAYPAL_FAILED });
    }
    const expected = { pence: Math.round((enriched.total != null ? enriched.total : enriched.subtotal) * 100), currency: 'GBP' };
    const work = paypal.confirmOrder(paypalOrderId, expected, {
      // Not captured yet: refuse BEFORE taking money when the address or stock is not OK.
      beforeCapture: () => {
        if (details.error) return () => detailsError(res, details);
        const problems = productStore.checkStock(cartLines(enriched));
        if (problems.length) return () => stockError(res, problems, products, req.session.cart);
        return null;
      },
    });
    try {
      verified = await work;
    } catch (err) {
      console.error('PayPal check failed for order', paypalOrderId, '-', err.message);
      verified = { ok: false, reason: 'PayPal API error', charged: null };
    }
    if (!verified.ok) {
      if (verified.refusal) return verified.refusal();
      if (verified.charged) console.error(`PayPal order ${paypalOrderId} was captured but NOT recorded (${verified.reason}) — check it in PayPal and refund if needed`);
      else console.error(`PayPal order ${paypalOrderId} not recorded: ${verified.reason}`);
      return res.status(400).json({ error: PAYPAL_FAILED });
    }
  }
  const taken = await productStore.decrementStock(cartLines(enriched), 'paypal order');
  if (!taken.ok && !livePaid) return stockError(res, taken.problems, products, req.session.cart);
  const order = {
    id: livePaid ? paypalOrderId : `pp_${crypto.randomUUID().slice(0, 8)}`,
    status: 'paid',
    demo: !livePaid,
    stock_conflict: !taken.ok,
    stockProblems: taken.problems,
    method: 'paypal',
    marketing_opt_in: details.marketing_opt_in === true,
    email: details.email || (req.body && req.body.email) || (user && user.email) || null,
    userId: user && user.id,
    items: enriched.items,
    subtotal: enriched.subtotal,
    ...orderPostage(enriched),
    shipping_address: details.address || null,
    address_problem: details.error || undefined,
    currency: 'GBP',
    ...(verified ? { amount_paid: verified.pence / 100, payment_ref: verified.captureId || paypalOrderId, paypal_capture_id: verified.captureId || null } : {}),
    message: livePaid
      ? 'PayPal payment confirmed with PayPal by the server.'
      : 'Demo PayPal — no money taken. Set PAYPAL_CLIENT_ID for live PayPal buttons.',
    createdAt: new Date().toISOString(),
  };
  const saved = await saveOrder(order);
  if (livePaid) req.session.paypalOrders = [...(req.session.paypalOrders || []), paypalOrderId].slice(-20);
  req.session.cart = emptyCart();
  return res.json({ order: { ...order, access_token: saved.access_token, order_number: saved.order_number } });
}

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'index.html'));
});

// Styled 404 for unknown public pages (JSON 404 for unknown /api/*).
app.use((req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.status(404).sendFile(path.join(__dirname, '..', 'public', '404.html'));
});

if (require.main === module) {
  Promise.all([
    productStore
      .pullFromGitHub()
      .then((ok) => ok && console.log('Loaded products.json from GitHub'))
      .catch((err) => console.error('Could not load products from GitHub, using local file:', err.message)),
    ordersStore
      .pullFromGitHub()
      .then((ok) => ok && console.log(`Loaded ${ordersStore.all().length} orders from the private orders repo`))
      .catch((err) => console.error('Could not load orders from the orders repo:', err.message)),
    reviews
      .pullFromGitHub()
      .then((ok) => ok && console.log(`Loaded ${reviews.data().reviews.length} reviews from the private orders repo`))
      .catch((err) => console.error('Could not load reviews from the orders repo:', err.message)),
    settingsStore
      .pullFromGitHub()
      .then((ok) => ok && console.log('Loaded settings.json from GitHub'))
      .catch((err) => console.error('Could not load settings from GitHub, using local file:', err.message)),
    auth
      .pullFromGitHub()
      .then((ok) => ok && console.log(`Loaded ${auth.customerList().length} customer accounts from the private orders repo`))
      .catch((err) => console.error('Could not load customer accounts from the orders repo:', err.message)),
    ledger
      .pullFromGitHub()
      .then((ok) => ok && console.log(`Loaded ${ledger.all().length} accounting ledger entries from the private orders repo`))
      .catch((err) => console.error('Could not load the accounting ledger from the orders repo:', err.message)),
    securityStore
      .pullFromGitHub()
      .then((ok) => ok && console.log('Loaded admin 2FA settings from the private orders repo'))
      .catch((err) => console.error('Could not load admin 2FA settings from the orders repo:', err.message)),
  ]).finally(() => app.listen(PORT, () => {
    // orders that pre-date the ledger (or were saved while it failed) get their entries now; idempotent
    try { const b = ledger.backfill(ordersStore.all(), settingsStore.get().fees || undefined); if (b.added.length) console.log(`Ledger: added ${b.added.length} entries for earlier orders`); } catch (err) { console.error('Ledger backfill failed:', err.message); }
    const mode = paymentMode(process.env);
    console.log(`TCG Shop running at ${BASE_URL}`);
    console.log(
      mode.demo
        ? 'Payment mode: DEMO (no Stripe/PayPal keys)'
        : `Payment mode: stripe=${mode.stripe} paypal=${mode.paypal}`
    );
    console.log(process.env.ADMIN_PASSWORD ? 'Admin page: /admin' : 'Admin page disabled (set ADMIN_PASSWORD)');
    emails.logStatus();
    const ost = ordersStore.status();
    console.log(ost.mode === 'github' ? `Orders: private repo ${ost.repo}${ost.warning ? ' — WARNING: ' + ost.warning : ''}` : 'WARNING: ' + ost.warning);
    console.log(royalmail.configured() ? `Royal Mail Click & Drop: connected (service ${royalmail.serviceCode()})` : 'Royal Mail Click & Drop: not connected (set ROYALMAIL_API_KEY)');
    if (royalmail.configured()) {
      // orders paid while the server was down / before a failed push: send them now, then fetch tracking
      royalmail.pushUnsent()
        .then((r) => r.tried && console.log(`Royal Mail: sent ${r.sent} of ${r.tried} waiting order(s) to Click & Drop`))
        .then(() => royalmail.syncTracking())
        .catch((err) => console.error('Royal Mail startup sync failed:', royalmail.scrub(err.message)));
    }
  }));
}

module.exports = app;
