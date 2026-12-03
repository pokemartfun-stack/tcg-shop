'use strict';
// Product-card title kicker: split a leading "Pokémon TCG" / "Pokemon TCG" for display only.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'public/js/shop.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'public/css/styles.css'), 'utf8');

function extract() {
  const partsStart = src.indexOf('function cardTitleParts');
  const htmlStart = src.indexOf('function cardTitleHtml');
  const cardStart = src.indexOf('function cardHtml');
  const postageStart = src.indexOf('// Subtle "Tracked 48');
  const escapeStart = src.indexOf('function escapeHtml');
  const stockStart = src.indexOf('function stockLabel');
  assert.ok(partsStart >= 0 && htmlStart > partsStart && cardStart > htmlStart, 'kicker helpers should be defined before cardHtml');
  assert.ok(postageStart > cardStart && escapeStart >= 0 && stockStart >= 0);
  const escapeEnd = src.indexOf('\n}\n', escapeStart);
  const stockFn = src.slice(stockStart, partsStart);
  const partsFn = src.slice(partsStart, postageStart);
  const escapeFn = src.slice(escapeStart, escapeEnd + 2);
  return new Function(`
    const formatGbp = (n) => '£' + Number(n).toFixed(2);
    function postageHint() { return ''; }
    ${escapeFn}
    ${stockFn}
    ${partsFn}
    return { cardTitleParts, cardTitleHtml, cardHtml, escapeHtml };
  `)();
}

const { cardTitleParts, cardTitleHtml, cardHtml } = extract();

function product(overrides) {
  return {
    id: 'p1',
    title: 'Pokemon TCG Eevee Evolution V Set - Chinese NM',
    image: '/uploads/example.jpg',
    images: ['/uploads/example.jpg'],
    condition: 'Very good',
    category: 'Trading card lots',
    price_gbp: 11,
    stock: 1,
    ...overrides,
  };
}

describe('card title kicker', () => {
  it('splits a leading "Pokemon TCG" prefix and leaves the remainder as the heading', () => {
    assert.deepEqual(
      cardTitleParts('Pokemon TCG Eevee Evolution V Set - Chinese NM'),
      { kicker: 'Pokémon TCG', heading: 'Eevee Evolution V Set - Chinese NM' }
    );
  });

  it('treats "Pokémon TCG" the same, case-insensitively', () => {
    assert.deepEqual(
      cardTitleParts('Pokémon TCG CHR Mixed Bundled - Chinese NM'),
      { kicker: 'Pokémon TCG', heading: 'CHR Mixed Bundled - Chinese NM' }
    );
    assert.deepEqual(
      cardTitleParts('POKEMON TCG Full Art Mixed Bundled - Chinese NM'),
      { kicker: 'Pokémon TCG', heading: 'Full Art Mixed Bundled - Chinese NM' }
    );
  });

  it('strips an optional trailing separator after the prefix', () => {
    assert.deepEqual(cardTitleParts('Pokemon TCG - Foo Bar'), { kicker: 'Pokémon TCG', heading: 'Foo Bar' });
    assert.deepEqual(cardTitleParts('Pokemon TCG: Foo Bar'), { kicker: 'Pokémon TCG', heading: 'Foo Bar' });
    assert.deepEqual(cardTitleParts('Pokemon TCG – Foo Bar'), { kicker: 'Pokémon TCG', heading: 'Foo Bar' });
  });

  it('leaves non-matching titles unchanged', () => {
    const samples = [
      'Tauros — Illustration Rare',
      'The Pokemon TCG handbook',
      'Pokemon',
      'Pokemon TCG',
      'Pokemon TCG:',
      'Pokemon TCG -',
      '',
    ];
    for (const title of samples) {
      assert.deepEqual(cardTitleParts(title), { kicker: null, heading: title }, title);
    }
    assert.deepEqual(cardTitleParts(undefined), { kicker: null, heading: '' });
  });

  it('does not mutate the stored title string', () => {
    const title = 'Pokemon TCG Eevee Evolution V Set - Chinese NM';
    const before = title;
    cardTitleParts(title);
    cardTitleHtml(title);
    cardHtml(product({ title }));
    assert.equal(title, before);
  });

  it('escapes HTML in the heading and keeps the full title in alt and aria-label', () => {
    const title = 'Pokemon TCG <b>Bold</b> & "quoted"';
    const html = cardHtml(product({ title, id: 'x<"id"' }));
    assert.match(html, /<span class="card-kicker">Pokémon TCG<\/span>/);
    assert.match(html, /<h2>&lt;b&gt;Bold&lt;\/b&gt; &amp; &quot;quoted&quot;<\/h2>/);
    assert.doesNotMatch(html, /<b>Bold<\/b>/);
    assert.match(html, /alt="Pokemon TCG &lt;b&gt;Bold&lt;\/b&gt; &amp; &quot;quoted&quot;"/);
    assert.match(html, /aria-label="View photos of Pokemon TCG &lt;b&gt;Bold&lt;\/b&gt; &amp; &quot;quoted&quot;"/);
  });

  it('renders a plain h2 for titles that do not start with the prefix', () => {
    const html = cardHtml(product({ title: 'Tauros — Illustration Rare' }));
    assert.doesNotMatch(html, /card-kicker/);
    assert.match(html, /<h2>Tauros — Illustration Rare<\/h2>/);
    assert.match(html, /alt="Tauros — Illustration Rare"/);
  });

  it('keeps the product viewer on the full stored title', () => {
    assert.match(src, /box\.querySelector\('\.gallery-main'\)\.alt = p\.title;/);
    assert.match(src, /box\.querySelector\('\.gallery-title'\)\.textContent = p\.title;/);
  });

  it('styles the kicker and lets the title use three lines with wrapping meta', () => {
    assert.match(css, /\.card-kicker\s*\{[^}]*display:\s*block/s);
    assert.match(css, /\.card-kicker\s*\{[^}]*color:\s*var\(--muted\)/s);
    assert.match(css, /\.card-body h2 \{[\s\S]*?-webkit-line-clamp:\s*3/);
    assert.doesNotMatch(css, /\.card-body h2 \{[\s\S]*?min-height:\s*calc\(1\.35em \* 2\)/);
    assert.match(css, /\.card-body \.meta \{ white-space: normal; \}/);
    assert.doesNotMatch(css, /\.card-body \.meta \{ white-space: nowrap/);
  });
});
