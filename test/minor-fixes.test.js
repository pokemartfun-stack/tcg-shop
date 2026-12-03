'use strict';
// Minor UX fixes: 44px tap targets, test-mode banner on cart/checkout, footer pin on short pages.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEST_BANNER = 'Test mode: Stripe test cards only — no real money is taken.';

describe('tap targets of at least 44px', () => {
  it('styles.css: Add to cart (.btn), gallery close/prev/next, and cart qty input are at least 44px', () => {
    const css = read('public/css/styles.css');
    assert.match(css, /\.btn\s*\{[^}]*min-height:\s*44px/s);
    assert.match(css, /\.gallery-close\s*\{[^}]*min-height:\s*44px/s);
    assert.match(css, /\.gallery-close\s*\{[^}]*min-width:\s*44px/s);
    assert.match(css, /\.gallery-nav\s*\{[^}]*min-height:\s*44px/s);
    assert.match(css, /\.gallery-nav\s*\{[^}]*min-width:\s*44px/s);
    assert.match(css, /\.qty-input\s*\{[^}]*min-height:\s*44px/s);
    assert.match(css, /\.qty-input\s*\{[^}]*min-width:\s*44px/s);
    // Mobile nav arrows must not shrink below 44px (previously 2.3rem).
    assert.match(css, /@media \(max-width: 640px\)[\s\S]*\.gallery-nav\s*\{[^}]*min-height:\s*44px/);
    assert.doesNotMatch(css, /\.gallery-nav \{ width: 2\.3rem/);
  });

  it('purchase.css: drawer qty/Remove, View full cart, checkout Sign in, and cart Remove are at least 44px', () => {
    const css = read('public/css/purchase.css');
    assert.match(css, /\.drawer-quantity button\s*\{[^}]*min-height:\s*44px/s);
    assert.match(css, /\.drawer-quantity button\s*\{[^}]*min-width:\s*44px/s);
    assert.match(css, /\.drawer-quantity \.remove\s*\{[^}]*min-height:\s*44px/s);
    assert.match(css, /\.drawer-footer\s*>\s*a:last-child\s*\{[^}]*min-height:\s*44px/s);
    assert.match(css, /\.purchase-page \.linkish\s*\{[^}]*min-height:\s*44px/s);
    assert.match(css, /\.purchase-page \.linkish\s*\{[^}]*min-width:\s*44px/s);
    assert.match(css, /\.cart-table td \.btn\s*\{[^}]*min-height:\s*44px/s);
  });
});

describe('test-mode banner on cart and checkout', () => {
  it('cart-page.js shows the shop test-mode text only when stripeMode is test', () => {
    const js = read('public/js/cart-page.js');
    assert.match(js, /stripeMode === 'test'/);
    assert.match(js, new RegExp("textContent = '" + TEST_BANNER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'"));
    // Existing demo wording is unchanged, and the banner stays hidden otherwise.
    assert.match(js, /Demo mode — checkout will not charge a real card or PayPal account\./);
    assert.match(js, /banner\.hidden = true/);
  });

  it('checkout.js shows the same test-mode text only when stripeMode is test', () => {
    const js = read('public/js/checkout.js');
    assert.match(js, /stripeMode === 'test'/);
    assert.match(js, new RegExp("textContent='" + TEST_BANNER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'"));
    // Existing demo wording and pay-button label are unchanged.
    assert.match(js, /Demo checkout — no money will be taken\./);
    assert.match(js, /Complete demo order/);
  });

  it('shop home still uses the same test-mode sentence', () => {
    const js = read('public/js/shop.js');
    assert.match(js, new RegExp("textContent = '" + TEST_BANNER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + "'"));
  });
});

describe('empty-basket footer pin', () => {
  it('body is a column flex container, main grows, purchase mains are not vertically centred', () => {
    const styles = read('public/css/styles.css');
    assert.match(styles, /body\s*\{[^}]*min-height:\s*100vh/s);
    assert.match(styles, /body\s*\{[^}]*display:\s*flex/s);
    assert.match(styles, /body\s*\{[^}]*flex-direction:\s*column/s);
    assert.match(styles, /body\s*>\s*main\s*\{[^}]*flex:\s*1 0 auto/s);
    const purchase = read('public/css/purchase.css');
    assert.match(purchase, /\.purchase-shell\s*\{[^}]*margin-top:\s*0/s);
    assert.match(purchase, /\.purchase-shell\s*\{[^}]*margin-bottom:\s*0/s);
  });
});
