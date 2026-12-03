// Homepage "See our reviews" link to the owner's Vinted profile (@pokemart25).
// The footer must stay unchanged. No figures, no second Vinted account, no eBay/Depop.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const VINTED_URL = 'https://www.vinted.co.uk/member/255154462-pokemart25';
const COMPANY_NO = '16870' + '472';

const EXPECTED_FOOTER = `<footer class="site-footer">
    <div class="container footer-inner">
      <nav class="footer-links" aria-label="Footer">
        <a href="/">Shop</a>
        <a href="/track">Track order</a>
        <a href="/contact">Contact us</a>
        <a href="/faq">FAQ</a>
        <a href="/privacy">Privacy</a>
        <a href="/terms">Terms</a>
      </nav>
      <p class="footer-legal">&copy; 2026 PO-KE-MART-FUN LIMITED &middot; Secure payments by Stripe &middot; UK delivery with Royal Mail</p>
      <p class="footer-note">Not affiliated with Nintendo / The Pok&eacute;mon Company.</p>
    </div>
  </footer>`;

function footerOf(html) {
  const m = html.match(/<footer class="site-footer">[\s\S]*?<\/footer>/);
  assert.ok(m, 'page is missing the site footer');
  return m[0];
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tcg-vinted-reviews-'));
fs.copyFileSync(path.join(__dirname, '..', 'data', 'products.json'), path.join(tmpDir, 'products.json'));
fs.writeFileSync(path.join(tmpDir, 'settings.json'), JSON.stringify({ shop_name: 'Po-ke Mart Fun' }));
process.env.PRODUCTS_FILE = path.join(tmpDir, 'products.json');
process.env.SETTINGS_FILE = path.join(tmpDir, 'settings.json');
process.env.ORDERS_FILE = path.join(tmpDir, 'orders.json');
delete process.env.GITHUB_TOKEN;
delete process.env.SHOW_PLACEHOLDER_LISTINGS;

const app = require('../server/index');
let server, base;
before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(tmpDir, { recursive: true, force: true }); });

const get = async (p) => {
  const r = await fetch(base + p);
  return { status: r.status, text: await r.text() };
};

describe('Vinted reviews link on the homepage', () => {
  it('the homepage has one plain "See our reviews" link to the @pokemart25 Vinted profile', async () => {
    const home = await get('/');
    assert.equal(home.status, 200);
    const html = home.text;

    const matches = [...html.matchAll(/<a class="vinted-reviews-link"[^>]*>[\s\S]*?<\/a>/g)];
    assert.equal(matches.length, 1, 'expected exactly one homepage reviews link');
    const tag = matches[0][0];
    assert.match(tag, new RegExp(`href="${VINTED_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`));
    assert.match(tag, /target="_blank"/);
    assert.match(tag, /rel="noopener"/);
    assert.equal(tag.replace(/<[^>]+>/g, '').trim(), 'See our reviews');

    // Always visible: not inside the optional Trainer Reviews block, and not in the footer.
    const reviews = html.match(/<section class="reviews" id="reviews"[\s\S]*?<\/section>/);
    assert.ok(reviews, 'existing Trainer Reviews section must remain');
    assert.doesNotMatch(reviews[0], /vinted-reviews-link/);
    assert.doesNotMatch(footerOf(html), /vinted-reviews-link/);
    assert.match(html, /<p class="vinted-reviews">\s*<a class="vinted-reviews-link"/);

    const also = await get('/index.html');
    assert.equal(also.status, 200);
    assert.match(also.text, /vinted-reviews-link/);
    assert.match(also.text, new RegExp(VINTED_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });

  it('the footer on the homepage is unchanged', async () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.equal(footerOf(src), EXPECTED_FOOTER);

    const home = await get('/');
    assert.equal(footerOf(home.text), EXPECTED_FOOTER);
  });

  it('does not add pokemartfun, eBay or Depop links, or the company number', async () => {
    const home = (await get('/')).text;
    const hrefs = [...home.matchAll(/href="([^"]+)"/g)].map((m) => m[1].toLowerCase());
    assert.equal(hrefs.filter((h) => h.includes('vinted.')).length, 1);
    assert.ok(hrefs.some((h) => h === VINTED_URL.toLowerCase()));
    assert.ok(!hrefs.some((h) => h.includes('pokemartfun')));
    assert.ok(!hrefs.some((h) => h.includes('3127175757')));
    assert.ok(!hrefs.some((h) => /ebay\./.test(h)));
    assert.ok(!hrefs.some((h) => /depop\./.test(h)));
    assert.doesNotMatch(home, /depop/i);
    assert.doesNotMatch(home, /ebay/i);
    assert.doesNotMatch(home, new RegExp(COMPANY_NO));

    const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.doesNotMatch(src, new RegExp(COMPANY_NO));

    const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'styles.css'), 'utf8');
    assert.doesNotMatch(css, new RegExp(COMPANY_NO));
    assert.match(css, /\.vinted-reviews-link[\s\S]*min-height:\s*44px/);
  });

  it('does not invent star ratings or review counts on the new link, and leaves the reviews feature in place', async () => {
    const home = (await get('/')).text;
    const block = home.match(/<p class="vinted-reviews">[\s\S]*?<\/p>/)[0];
    assert.doesNotMatch(block, /★|⭐|\d+\s*reviews|rating/i);
    assert.match(home, /id="reviews"/);
    assert.match(home, /id="review-list"/);
    assert.match(home, /src="\/js\/reviews\.js"/);
  });
});
