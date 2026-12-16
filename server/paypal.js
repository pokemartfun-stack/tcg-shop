'use strict';
// Server-side PayPal check: before an order is recorded, the server asks PayPal's REST API for the
// order, captures it if the buyer has only approved it, and confirms the captured amount.
// Env: PAYPAL_CLIENT_ID (already used by the checkout button), PAYPAL_CLIENT_SECRET (new, server
// only), PAYPAL_ENV = "live" for real payments (anything else uses the PayPal sandbox).

const ORDER_ID_RE = /^[A-Za-z0-9-]{5,64}$/;

function configured(env = process.env) {
  return Boolean(env.PAYPAL_CLIENT_ID && env.PAYPAL_CLIENT_SECRET);
}

function apiBase(env = process.env) {
  return String(env.PAYPAL_ENV || '').toLowerCase() === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
}

class PayPalError extends Error {
  constructor(message, status) { super(message); this.name = 'PayPalError'; this.status = status; }
}

let cachedToken = null; // { token, expiresAt, key }

async function accessToken() {
  const id = process.env.PAYPAL_CLIENT_ID;
  const secret = process.env.PAYPAL_CLIENT_SECRET;
  const key = `${apiBase()}|${id}`;
  if (cachedToken && cachedToken.key === key && cachedToken.expiresAt > Date.now() + 60000) return cachedToken.token;
  const res = await fetch(`${apiBase()}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new PayPalError(`PayPal sign-in failed (HTTP ${res.status})`, res.status);
  const d = await res.json();
  cachedToken = { token: d.access_token, expiresAt: Date.now() + (Number(d.expires_in) || 300) * 1000, key };
  return cachedToken.token;
}

async function call(method, path, extraHeaders = {}) {
  const res = await fetch(`${apiBase()}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json', ...extraHeaders },
    body: method === 'POST' ? '{}' : undefined,
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) {
    // ORDER_ALREADY_CAPTURED: someone (e.g. an older cached checkout page) captured it already.
    const issue = d && Array.isArray(d.details) && d.details[0] && d.details[0].issue;
    throw new PayPalError(`PayPal ${method} ${path.split('/').slice(0, 4).join('/')} failed (HTTP ${res.status}${issue ? ' ' + issue : ''})`, res.status);
  }
  return d;
}

/** GET /v2/checkout/orders/:id (exported so tests can stub it). */
function getOrder(id) {
  return call('GET', `/v2/checkout/orders/${encodeURIComponent(id)}`);
}

/** POST /v2/checkout/orders/:id/capture with an idempotency key, so a retry never charges twice. */
function captureOrder(id) {
  return call('POST', `/v2/checkout/orders/${encodeURIComponent(id)}/capture`, { 'PayPal-Request-Id': `capture-${id}` });
}

const toPence = (v) => {
  if (!/^\d+(\.\d{1,2})?$/.test(String(v == null ? '' : v))) return NaN;
  return Math.round(Number(v) * 100);
};

/** Amount the order asks for (one purchase unit) as { pence, currency }, or null. */
function orderAmount(order) {
  const units = (order && order.purchase_units) || [];
  if (units.length !== 1 || !units[0].amount) return null;
  return { pence: toPence(units[0].amount.value), currency: String(units[0].amount.currency_code || '').toUpperCase() };
}

/** Completed captures: { pence, currency, captureId } (all captures must be COMPLETED, one currency), or null. */
function capturedAmount(order) {
  const units = (order && order.purchase_units) || [];
  if (units.length !== 1) return null;
  const caps = (units[0].payments && units[0].payments.captures) || [];
  if (!caps.length || caps.some((c) => c.status !== 'COMPLETED' || !c.amount)) return null;
  const currencies = new Set(caps.map((c) => String(c.amount.currency_code || '').toUpperCase()));
  if (currencies.size !== 1) return null;
  const pence = caps.reduce((sum, c) => sum + toPence(c.amount.value), 0);
  return { pence, currency: [...currencies][0], captureId: caps[0].id || null };
}

const matches = (got, expected) => Boolean(got) && Number.isFinite(got.pence) && got.pence === expected.pence && got.currency === expected.currency;

/**
 * Confirm a PayPal order for the expected amount ({ pence, currency }).
 *  - APPROVED: checks the amount and runs `beforeCapture()` (stock / address checks) BEFORE capturing,
 *    so a mismatch or a sold-out card means the buyer is never charged; then captures.
 *  - COMPLETED (captured by the browser): checks what was actually captured.
 * Returns { ok: true, capturedNow, captureId, pence } or { ok: false, reason, charged, refusal? }.
 * `refusal` is whatever beforeCapture() returned to stop (e.g. a stock error response to send).
 */
async function confirmOrder(id, expected, { beforeCapture } = {}) {
  let order = await module.exports.getOrder(id);
  let capturedNow = false;
  if (order.status === 'APPROVED') {
    if (!matches(orderAmount(order), expected)) return { ok: false, reason: 'amount mismatch (not captured)', charged: false };
    if (beforeCapture) {
      const refusal = await beforeCapture();
      if (refusal) return { ok: false, reason: 'refused before capture', charged: false, refusal };
    }
    try {
      order = await module.exports.captureOrder(id);
      capturedNow = true;
    } catch (err) {
      if (!/ORDER_ALREADY_CAPTURED/.test(err.message)) throw err;
      order = await module.exports.getOrder(id);
    }
  }
  if (order.status !== 'COMPLETED') return { ok: false, reason: `status ${order.status || 'unknown'}`, charged: false };
  const got = capturedAmount(order);
  if (!got) return { ok: false, reason: 'capture not completed', charged: true };
  if (!matches(got, expected)) return { ok: false, reason: `captured ${got.currency} ${got.pence}p, expected ${expected.currency} ${expected.pence}p`, charged: true };
  return { ok: true, capturedNow, captureId: got.captureId, pence: got.pence };
}

function _reset() { cachedToken = null; }

module.exports = { configured, apiBase, getOrder, captureOrder, confirmOrder, orderAmount, capturedAmount, ORDER_ID_RE, PayPalError, _reset };
