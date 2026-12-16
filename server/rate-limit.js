'use strict';
// Small in-memory rate limiter (one Render instance, so no shared store is needed).
// Keyed by req.ip, which honours app.set('trust proxy', 1) for Render's proxy.

function createLimiter({ windowMs, max, message }) {
  const hits = new Map(); // ip -> { count, resetAt }
  function prune(now) {
    for (const [k, v] of hits) if (v.resetAt <= now) hits.delete(k);
  }
  function limiter(req, res, next) {
    const now = Date.now();
    if (hits.size > 5000) prune(now);
    const key = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown';
    let e = hits.get(key);
    if (!e || e.resetAt <= now) { e = { count: 0, resetAt: now + windowMs }; hits.set(key, e); }
    e.count += 1;
    const secs = Math.max(1, Math.ceil((e.resetAt - now) / 1000));
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - e.count)));
    res.setHeader('RateLimit-Reset', String(secs));
    if (e.count > max) {
      res.setHeader('Retry-After', String(secs));
      return res.status(429).json({ error: message, retryAfterSeconds: secs });
    }
    next();
  }
  limiter.reset = () => hits.clear();
  return limiter;
}

// Customer sign-in and sign-up: each allows 5 attempts per IP per 15 minutes (every request counts).
const AUTH_WINDOW_MS = 15 * 60 * 1000;
const AUTH_MAX = 5;
const MESSAGE = 'Too many attempts from your connection. Please wait 15 minutes and try again.';
const loginLimiter = createLimiter({ windowMs: AUTH_WINDOW_MS, max: AUTH_MAX, message: MESSAGE });
const registerLimiter = createLimiter({ windowMs: AUTH_WINDOW_MS, max: AUTH_MAX, message: MESSAGE });

module.exports = { createLimiter, loginLimiter, registerLimiter, AUTH_WINDOW_MS, AUTH_MAX };
