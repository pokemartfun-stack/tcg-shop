'use strict';
// Customer pages are served with the current shop settings already in the HTML:
// banner <img> (src + aspect ratio), page background, logo and shop name. Before, all of
// that was filled in by JavaScript after an extra /api/settings request, so a cold Render
// instance, a slow connection or a failed request left a plain dark page with no banner.
const fs = require('fs');
const path = require('path');
const settingsStore = require('./settings-store');
const images = require('./images');
const { parseTab } = require('../public/js/categories');

let sharp = null;
try { sharp = require('sharp'); } catch { /* ratio is optional */ }

const PUBLIC = path.join(__dirname, '..', 'public');
const PAGES = { '/checkout': 'checkout.html', '/track': 'track.html', '/track.html': 'track.html', '/thank-you': 'success.html', '/': 'index.html', '/index.html': 'index.html', '/cart.html': 'cart.html', '/checkout.html': 'checkout.html', '/success.html': 'success.html', '/success': 'success.html' };
// Info pages: served with and without .html
for (const name of ['contact', 'faq', 'privacy', 'terms']) {
  PAGES['/' + name] = name + '.html';
  PAGES['/' + name + '.html'] = name + '.html';
}
// Optional company details: set CONTACT_EMAIL, COMPANY_ADDRESS or VAT_NUMBER on
// Render to fill the matching slots on Contact, FAQ, Privacy and Terms. If a
// value is unset, the slot and its label are left out — nothing is invented.
const EMAIL_RE = /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[a-z]{2,}$/i;
function oneLine(v) {
  return String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
}
function contactEmail(opts = {}) {
  const e = opts.contactEmail === undefined ? String(process.env.CONTACT_EMAIL || '').trim() : oneLine(opts.contactEmail);
  return EMAIL_RE.test(e) ? e : '';
}
function companyAddress(opts = {}) {
  return oneLine(opts.companyAddress === undefined ? process.env.COMPANY_ADDRESS : opts.companyAddress);
}
function vatNumber(opts = {}) {
  return oneLine(opts.vatNumber === undefined ? process.env.VAT_NUMBER : opts.vatNumber);
}
function fillValueMarkers(html, values) {
  let out = html;
  out = out.replace(/<span data-contact-email><\/span>/g,
    values['contact-email'] ? `<a href="mailto:${esc(values['contact-email'])}">${esc(values['contact-email'])}</a>` : '');
  out = out.replace(/<span data-company-address><\/span>/g,
    values['company-address'] ? esc(values['company-address']) : '');
  out = out.replace(/<span data-vat-number><\/span>/g,
    values['vat-number'] ? esc(values['vat-number']) : '');
  return out;
}
function applyOptionalBlocks(html, values) {
  let out = html;
  for (const [name, value] of Object.entries(values)) {
    out = out.replace(new RegExp(`<(p|span|div)([^>]*\\sdata-if="${name}"[^>]*)>([\\s\\S]*?)</\\1>`, 'g'),
      (_m, tag, attrs, body) => {
        if (!value) return '';
        const cleaned = attrs.replace(/\s*hidden\b/g, '').replace(new RegExp(`\\s*data-if="${name}"`), '');
        return `<${tag}${cleaned}>${body}</${tag}>`;
      });
    out = out.replace(new RegExp(`<(p|span|div)([^>]*\\sdata-unless="${name}"[^>]*)>([\\s\\S]*?)</\\1>`, 'g'),
      (_m, tag, attrs, body) => {
        if (value) return '';
        const cleaned = attrs.replace(new RegExp(`\\s*data-unless="${name}"`), '');
        return `<${tag}${cleaned}>${body}</${tag}>`;
      });
  }
  return out;
}
function fillOptionalDetails(html, opts = {}) {
  const values = {
    'contact-email': contactEmail(opts),
    'company-address': companyAddress(opts),
    'vat-number': vatNumber(opts),
  };
  return applyOptionalBlocks(fillValueMarkers(html, values), values);
}
const SAFE_URL = /^(https?:\/\/|\/)[^"'()\s\\<>]*$/i;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const okUrl = (u) => typeof u === 'string' && SAFE_URL.test(u);

const templates = new Map();
function template(file) {
  if (!templates.has(file) || process.env.NODE_ENV === 'test') {
    templates.set(file, fs.readFileSync(path.join(PUBLIC, file), 'utf8'));
  }
  return templates.get(file);
}

const ratioCache = new Map(); // url -> { mtime, ratio }
/** "1200 / 300" for our own banner file (first frame of a GIF), else null. */
async function bannerRatio(url) {
  const m = /^\/images\/banner\.(jpg|gif)(\?|$)/.exec(url || '');
  if (!m || !sharp) return null;
  const file = images.bannerFile(m[1]);
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  const hit = ratioCache.get(url);
  if (hit && hit.mtime === stat.mtimeMs) return hit.ratio;
  try {
    const meta = await sharp(file).metadata();
    const h = meta.pageHeight || meta.height;
    const ratio = meta.width && h ? `${meta.width} / ${h}` : null;
    ratioCache.set(url, { mtime: stat.mtimeMs, ratio });
    return ratio;
  } catch { return null; }
}

// ---------------- Page theme stylesheet (CSP-friendly replacement for inline styles) ----------------
const THEME_PATH = '/css/page-theme.css';
const RATIO_RE = /^\d{1,5} \/ \d{1,5}$/;
/** CSS for the page background variable + real banner ratio, from the current settings ('' if none). */
function themeCss(s, ratio) {
  const rules = [];
  // okUrl() rejects quotes, brackets, backslashes and spaces, and encodeURI escapes anything else odd.
  if (okUrl(s.background_image)) rules.push(`html.has-page-bg { --page-bg-image: url("${encodeURI(s.background_image)}"); }`);
  if (okUrl(s.banner_image) && ratio && RATIO_RE.test(ratio)) rules.push(`#hero-img { aspect-ratio: ${ratio}; }`);
  return rules.join('\n');
}
const themeVersion = (css) => require('crypto').createHash('sha256').update(css).digest('hex').slice(0, 12);

async function themeHandler(req, res) {
  const s = settingsStore.get();
  const css = themeCss(s, await bannerRatio(s.banner_image));
  res.setHeader('Content-Type', 'text/css; charset=UTF-8');
  // The ?v= in the page link changes whenever the CSS changes, so a matching URL can be cached for good.
  res.setHeader('Cache-Control', req.query && req.query.v === themeVersion(css) ? 'public, max-age=31536000, immutable' : 'no-cache');
  res.end(req.method === 'HEAD' ? undefined : css);
}

/** Pure HTML transform (exported for tests). */
function render(html, s, ratio, opts = {}) {
  let out = html;
  // Shop tabs: mark the tab from ?tab=… as current, so /?tab=sealed paints the right tab first.
  if (out.includes('id="shop-tabs"')) {
    const tab = parseTab(opts.tab);
    out = out.replace(/<a class="shop-tab[^"]*" href="([^"]*)" data-tab="([a-z]+)"(?: aria-current="page")?>/g,
      (_m, href, id) => id === tab
        ? `<a class="shop-tab active" href="${href}" data-tab="${id}" aria-current="page">`
        : `<a class="shop-tab" href="${href}" data-tab="${id}">`);
  }
  // Page background: class on <html>; the CSS variable (and the banner ratio) come from the small
  // /css/page-theme.css stylesheet linked in <head>, so the first paint already has them without
  // inline style attributes (the Content-Security-Policy allows no inline styles).
  if (okUrl(s.background_image)) {
    out = out.replace('<html lang="en-GB">', '<html lang="en-GB" class="has-page-bg">');
  }
  const css = themeCss(s, ratio);
  if (css) out = out.replace('</head>', `  <link rel="stylesheet" href="${THEME_PATH}?v=${themeVersion(css)}" />\n</head>`);
  // Logo + shop name in the nav.
  if (okUrl(s.logo_image)) {
    out = out.replace(/(<img class="brand-logo" src=")[^"]*(")/g, `$1${esc(s.logo_image)}$2`);
  }
  if (s.shop_name) {
    out = out.replace(/(<span class="brand-name" data-shop-name>)[^<]*(<\/span>)/g, `$1${esc(s.shop_name)}$2`);
    out = out.replace(/(<h1 id="hero-name">)[^<]*(<\/h1>)/, `$1${esc(s.shop_name)}$2`);
  }
  out = out.replace(/(<p id="hero-tagline")>[^<]*(<\/p>)/, s.tagline ? `$1>${esc(s.tagline)}$2` : '$1 hidden>$2');
  // Banner: real <img> with src + ratio, so the browser starts downloading it straight away
  // and reserves the right height before it arrives.
  const heroClasses = ['hero-banner'];
  if (okUrl(s.banner_image)) {
    heroClasses.push('has-image');
    const alt = esc(`${s.shop_name || 'Po-ke Mart Fun'} — Pokémon trading cards, packs and collectibles`);
    const img = `<img class="hero-img" id="hero-img" alt="${alt}" src="${esc(s.banner_image)}" fetchpriority="high" />`;
    // Our own animated banner GIF also has a much smaller animated WebP twin (public/images/banner.webp):
    // browsers that support it download that; the GIF stays as the fallback <img>.
    const gif = /^\/images\/banner\.gif(\?v=\d+)?$/.exec(s.banner_image);
    const webp = gif && opts.bannerWebp !== false && fs.existsSync(images.bannerFile('webp'));
    out = out.replace('<img class="hero-img" id="hero-img" alt="Po-ke Mart Fun banner" hidden />',
      webp ? `<picture class="hero-picture"><source type="image/webp" srcset="/images/banner.webp${gif[1] || ''}">${img}</picture>` : img);
  }
  out = fillOptionalDetails(out, opts);
  if (s.show_banner_text) heroClasses.push('show-text');
  out = out.replace('<section class="hero-banner" id="hero-banner"', `<section class="${heroClasses.join(' ')}" id="hero-banner"`);
  return out;
}

async function handler(req, res, next) {
  if (req.path === THEME_PATH && (req.method === 'GET' || req.method === 'HEAD')) {
    return themeHandler(req, res).catch((err) => { console.error('Page theme CSS failed:', err.message); res.status(500).end(); });
  }
  const file = PAGES[req.path];
  if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) return next();
  try {
    const s = settingsStore.get();
    const html = render(template(file), s, await bannerRatio(s.banner_image), { tab: req.query && req.query.tab });
    res.setHeader('Content-Type', 'text/html; charset=UTF-8');
    res.setHeader('Cache-Control', 'no-cache'); // always revalidate: settings can change any time
    res.end(req.method === 'HEAD' ? undefined : html);
  } catch (err) {
    console.error('Page render failed, serving static file:', err.message);
    next();
  }
}

module.exports = { handler, render, bannerRatio, themeCss, THEME_PATH };
