'use strict';
// Security headers (Content-Security-Policy, Permissions-Policy) and Cache-Control for static files.
// Kept in one place so the policy can be read, tested and changed without touching every route.

const STRIPE = {
  script: ['https://js.stripe.com'],
  frame: ['https://js.stripe.com', 'https://hooks.stripe.com'],
  connect: ['https://api.stripe.com'],
};
// The track / thank-you pages show an OpenStreetMap iframe of the delivery town.
const MAP_FRAME = ['https://www.openstreetmap.org'];
// PayPal JS SDK (only loaded on the checkout page when PAYPAL_CLIENT_ID is set). PayPal's own
// CSP guide also needs 'unsafe-inline' styles for the buttons it injects, so that is only added then.
const PAYPAL = {
  script: ['https://www.paypal.com', 'https://www.paypalobjects.com'],
  frame: ['https://www.paypal.com', 'https://www.sandbox.paypal.com'],
  connect: ['https://www.paypal.com', 'https://www.sandbox.paypal.com'],
};

function contentSecurityPolicy(env = process.env) {
  const paypal = Boolean(env.PAYPAL_CLIENT_ID);
  const d = {
    'default-src': ["'self'"],
    'script-src': ["'self'", ...STRIPE.script, ...(paypal ? PAYPAL.script : [])],
    'style-src': ["'self'", ...(paypal ? ["'unsafe-inline'"] : [])],
    'font-src': ["'self'"],
    'img-src': ["'self'", 'data:', 'blob:', 'https:'],
    'connect-src': ["'self'", ...STRIPE.connect, ...(paypal ? PAYPAL.connect : [])],
    'frame-src': [...STRIPE.frame, ...MAP_FRAME, ...(paypal ? PAYPAL.frame : [])],
    'form-action': ["'self'"],
    'base-uri': ["'self'"],
    'object-src': ["'none'"],
    'frame-ancestors': ["'self'"],
  };
  return Object.entries(d).map(([k, v]) => `${k} ${v.join(' ')}`).join('; ');
}

const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=()';

function headers(req, res, next) {
  res.setHeader('Content-Security-Policy', contentSecurityPolicy(process.env));
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
  next();
}

// Static files keep their names between deploys (no content hash), so CSS/JS are cached for one
// hour only: a deploy reaches every browser within the hour. Images/fonts change rarely (and
// changed shop images get a new ?v= URL), so they get a day. HTML always revalidates.
const CACHE = {
  code: 'public, max-age=3600',
  media: 'public, max-age=86400',
  html: 'no-cache',
};
function staticCacheControl(res, filePath) {
  const ext = String(filePath).toLowerCase().split('.').pop();
  if (ext === 'html') res.setHeader('Cache-Control', CACHE.html);
  else if (ext === 'css' || ext === 'js') res.setHeader('Cache-Control', CACHE.code);
  else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'woff2', 'woff'].includes(ext)) res.setHeader('Cache-Control', CACHE.media);
}

module.exports = { headers, contentSecurityPolicy, PERMISSIONS_POLICY, staticCacheControl, CACHE };
