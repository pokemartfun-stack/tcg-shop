(function () {
const { api, formatGbp } = window.TCG;
const CAT = window.TCGCategories;

let ALL = [];
let POSTAGE = null; // settings.postage: Royal Mail Tracked 48 price per band
// Current shop section (tab): from ?tab=… so links like /?tab=sealed open the right tab.
let TAB = CAT.parseTab(new URLSearchParams(location.search).get('tab'));
const $ = (id) => document.getElementById(id);
const inTab = () => CAT.productsInTab(ALL, TAB);

async function showModeBanner() {
  const cfg = await api('/api/config');
  const banner = $('mode-banner');
  if (!banner) return;
  banner.hidden = false;
  banner.classList.remove('ok', 'test');
  if (cfg.mode.demo) {
    banner.textContent =
      'Demo payment mode — Stripe/PayPal keys not set. You can still browse, cart, and complete a fake order at checkout.';
    return;
  }
  // Test Stripe keys must never use the green "Live" banner, even if PayPal is also set.
  if (cfg.mode.stripe && cfg.mode.stripeMode !== 'live') {
    banner.classList.add('test');
    banner.textContent = 'Test mode: Stripe test cards only — no real money is taken.';
    return;
  }
  if (cfg.mode.stripe && cfg.mode.stripeMode === 'live') {
    banner.classList.add('ok');
    const parts = ['Stripe (card / Apple Pay)'];
    if (cfg.mode.paypal) parts.push('PayPal');
    banner.textContent = 'Live payment methods enabled: ' + parts.join(', ');
    return;
  }
  const parts = [];
  if (cfg.mode.paypal) parts.push('PayPal');
  banner.textContent = parts.length ? 'Payment methods enabled: ' + parts.join(', ') : '';
  if (!parts.length) banner.hidden = true;
}

// Banner: the uploaded image is shown as an <img> at its natural aspect ratio (whole picture,
// full colour, no overlay). The shop name/tagline stay in the page as a (visually hidden) h1
// unless the admin turns on "Show shop name over banner".
function applyHero(s) {
  const hero = $('hero-banner');
  const img = $('hero-img');
  const url = s.banner_image || '';
  const okUrl = /^(https?:\/\/|\/)[^"'()\s\\<>]*$/i.test(url);
  hero.classList.toggle('has-image', okUrl);
  img.hidden = !okUrl;
  if (okUrl) {
    if (img.getAttribute('src') !== url) img.setAttribute('src', url);
  } else {
    img.removeAttribute('src');
  }
  hero.classList.toggle('show-text', Boolean(s.show_banner_text));
}

async function showHero() {
  // The server already renders the banner <img> (src + ratio) into the HTML; this keeps the
  // ratio exact once the picture loads and picks up settings changed since the page was served.
  const img = $('hero-img');
  const fixRatio = () => { if (img.naturalWidth) img.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`; };
  img.addEventListener('load', fixRatio);
  if (img.complete) fixRatio();
  try {
    const s = await api('/api/settings');
    $('hero-name').textContent = s.shop_name || 'Po-ke Mart Fun';
    $('hero-tagline').textContent = s.tagline || '';
    $('hero-tagline').hidden = !s.tagline;
    applyHero({ banner_image: s.banner_image || '', show_banner_text: Boolean(s.show_banner_text) });
  } catch { /* keep what the server rendered */ }
}

function stockLabel(p) {
  if (p.stock < 1) return '<span class="stock-badge out">Out of stock</span>';
  if (p.stock <= 2) return `<span class="stock-badge low">Only ${p.stock} left</span>`;
  return `<span class="stock-badge">${p.stock} in stock</span>`;
}

// Display-only split: a leading "Pokemon TCG" / "Pokémon TCG" becomes a muted kicker.
// Stored product titles are not changed. The remainder is shown in the card h2.
function cardTitleParts(title) {
  const raw = String(title ?? '');
  const m = raw.match(/^(pokemon|pokémon)\s+tcg(?:\s*[-–—:]\s*|\s+)(\S.*)$/i);
  if (!m) return { kicker: null, heading: raw };
  const heading = m[2].trim();
  // Ignore a leftover separator with no real remainder (e.g. "Pokemon TCG -").
  if (!heading || !/[A-Za-z0-9]/.test(heading)) return { kicker: null, heading: raw };
  return { kicker: 'Pokémon TCG', heading };
}

function cardTitleHtml(title) {
  const { kicker, heading } = cardTitleParts(title);
  const kickerHtml = kicker ? `<span class="card-kicker">${escapeHtml(kicker)}</span>` : '';
  return `${kickerHtml}<h2>${escapeHtml(heading)}</h2>`;
}

function cardHtml(p) {
  const out = p.stock < 1;
  return `
    <article class="card${out ? ' sold-out' : ''}" data-product-id="${escapeHtml(p.id)}">
      <div class="card-img" data-gallery="${escapeHtml(p.id)}" role="button" tabindex="0" aria-label="View photos of ${escapeHtml(p.title)}${(p.images || []).length > 1 ? `, ${p.images.length} photos` : ''}${out ? ', out of stock' : ''}">
        <img src="${escapeHtml(p.image)}" alt="${escapeHtml(p.title)}" width="400" height="560" loading="lazy" />
        ${(p.images || []).length > 1 ? `<span class="photo-count" aria-hidden="true">📷 ${p.images.length}</span>` : ''}
        ${out ? '<span class="ribbon" aria-hidden="true">Out of stock</span>' : ''}
      </div>
      <div class="card-body">
        ${cardTitleHtml(p.title)}
        <div class="meta">${escapeHtml(p.condition)} · ${escapeHtml(p.category)}</div>
        <div class="meta">${stockLabel(p)}</div>
        <div class="price">${formatGbp(p.price_gbp)}</div>
        ${postageHint(p)}
        <div class="card-actions">
          <button type="button" class="btn block" data-add="${escapeHtml(p.id)}" ${out ? 'disabled aria-disabled="true"' : ''}>
            ${out ? 'Out of stock' : 'Add to cart'}
          </button>
        </div>
      </div>
    </article>`;
}

// Subtle "Tracked 48 postage from £x" under the price (one postage charge per order).
function postageHint(p) {
  const band = p.postage_band || (['Trading cards', 'Trading card lots'].includes(p.category) ? 'Large Letter' : 'Small Parcel');
  const b = POSTAGE && POSTAGE.bands && POSTAGE.bands[band];
  if (!b || !Number.isFinite(Number(b.price))) return '';
  return `<div class="postage-hint" title="Royal Mail Tracked 48 · ${escapeHtml(band)} · one postage charge per order">Tracked 48 postage from ${formatGbp(b.price)}</div>`;
}

function readFilters() {
  const num = (v) => (v === '' ? null : Number(v));
  return {
    q: $('f-search').value.trim().toLowerCase(),
    category: $('f-category').value,
    condition: $('f-condition').value,
    min: num($('f-min').value),
    max: num($('f-max').value),
    inStock: $('f-instock').checked,
    sort: $('f-sort').value,
  };
}

function applyFilters() {
  const f = readFilters();
  const tab = CAT.getTab(TAB);
  const pool = inTab();
  let list = pool.filter((p) => {
    if (f.q && !(`${p.title} ${p.description || ''}`.toLowerCase().includes(f.q))) return false;
    if (f.category && p.category !== f.category) return false;
    if (f.condition && p.condition !== f.condition) return false;
    if (f.min != null && p.price_gbp < f.min) return false;
    if (f.max != null && p.price_gbp > f.max) return false;
    if (f.inStock && p.stock < 1) return false;
    return true;
  });
  const stockLast = (a, b) => Number(a.stock < 1) - Number(b.stock < 1);
  const sorters = {
    newest: (a, b) => stockLast(a, b) || (Date.parse(b.added_at || 0) || 0) - (Date.parse(a.added_at || 0) || 0) || a._i - b._i,
    'price-asc': (a, b) => stockLast(a, b) || a.price_gbp - b.price_gbp,
    'price-desc': (a, b) => stockLast(a, b) || b.price_gbp - a.price_gbp,
    name: (a, b) => stockLast(a, b) || a.title.localeCompare(b.title, 'en-GB'),
  };
  list = list.slice().sort(sorters[f.sort] || sorters.newest);

  const grid = $('product-grid');
  const noun = `${tab.noun}${pool.length === 1 ? '' : 's'}`;
  $('f-count').textContent = pool.length ? `Showing ${list.length} of ${pool.length} ${noun} in ${tab.label}` : '';
  grid.innerHTML = list.length
    ? list.map(cardHtml).join('')
    : !pool.length
      ? `<div class="empty empty-tab"><span class="empty-ball" aria-hidden="true"></span><p class="empty-title">${escapeHtml(tab.empty)}</p><p>Meanwhile, have a look at our <a href="/?tab=cards" data-tab="cards">Cards &amp; Lots</a>.</p></div>`
      : `<p class="empty">No ${tab.noun}s match those filters. <button type="button" class="linkish" data-clear>Clear filters</button></p>`;
  const c = grid.querySelector('[data-clear]');
  if (c) c.addEventListener('click', clearFilters);
}

function clearFilters() {
  $('f-search').value = '';
  $('f-category').value = '';
  $('f-condition').value = '';
  $('f-min').value = '';
  $('f-max').value = '';
  $('f-instock').checked = false;
  $('f-sort').value = 'newest';
  applyFilters();
}

// Tabs: highlight the current one, show product counts, and fit the Type / Condition
// dropdowns to the products in this tab (Type = singles vs lots, only in Cards & Lots).
function refreshTabUi() {
  const tab = CAT.getTab(TAB);
  document.querySelectorAll('#shop-tabs [data-tab]').forEach((a) => {
    const on = a.getAttribute('data-tab') === TAB;
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  CAT.TABS.forEach((t) => {
    const el = document.querySelector(`[data-tab-count="${t.id}"]`);
    if (el) el.textContent = ALL.length ? String(CAT.productsInTab(ALL, t.id).length) : '';
  });
  const pool = inTab();
  const catSel = $('f-category');
  const curCat = catSel.value;
  $('f-category-wrap').hidden = tab.categories.length < 2;
  catSel.innerHTML = '<option value="">All</option>' + tab.categories.map((c) => `<option>${escapeHtml(c)}</option>`).join('');
  catSel.value = tab.categories.includes(curCat) ? curCat : '';
  const sel = $('f-condition');
  const current = sel.value;
  const conditions = [...new Set(pool.map((p) => p.condition).filter(Boolean))].sort();
  sel.innerHTML = '<option value="">All</option>' +
    conditions.map((c) => `<option>${escapeHtml(c)}</option>`).join('');
  sel.value = conditions.includes(current) ? current : '';
  $('f-search').placeholder = `Search ${tab.label}…`;
}

function setTab(id, push) {
  TAB = CAT.parseTab(id);
  if (push) {
    const url = new URL(location.href);
    if (TAB === CAT.DEFAULT_TAB) url.searchParams.delete('tab'); else url.searchParams.set('tab', TAB);
    history.pushState({ tab: TAB }, '', url.pathname + url.search + url.hash);
  }
  refreshTabUi();
  applyFilters();
}

async function loadProducts() {
  const [list, settings] = await Promise.all([api('/api/products'), api('/api/settings').catch(() => null)]);
  if (settings && settings.postage) POSTAGE = settings.postage;
  ALL = list.map((p, i) => ({ ...p, _i: i }));
  refreshTabUi();
  applyFilters();
}

function wire() {
  // Tabs are real links (work without JS / can be shared); with JS they switch instantly.
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-tab]');
    if (!a || e.ctrlKey || e.metaKey || e.shiftKey || e.button > 0) return;
    e.preventDefault();
    setTab(a.getAttribute('data-tab'), true);
    if (!a.closest('#shop-tabs')) $('shop-tabs').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  });
  window.addEventListener('popstate', () => setTab(new URLSearchParams(location.search).get('tab'), false));
  ['f-search', 'f-min', 'f-max'].forEach((id) => $(id).addEventListener('input', applyFilters));
  ['f-category', 'f-condition', 'f-sort', 'f-instock'].forEach((id) => $(id).addEventListener('change', applyFilters));
  $('f-clear').addEventListener('click', clearFilters);
  $('f-toggle').addEventListener('click', () => {
    const more = $('f-more');
    const open = more.classList.toggle('open');
    $('f-toggle').setAttribute('aria-expanded', String(open));
  });

  // Simple gallery: click a card photo to see all its photos.
  $('product-grid').addEventListener('click', (e) => {
    const g = e.target.closest('[data-gallery]');
    if (g) openGallery(g.getAttribute('data-gallery'));
  });
  $('product-grid').addEventListener('keydown', (e) => {
    const g = e.target.closest('[data-gallery]');
    if (g && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openGallery(g.getAttribute('data-gallery')); }
  });

  // Event delegation: grid is re-rendered on every filter change.
  $('product-grid').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-add]');
    if (!btn || btn.disabled) return;
    btn.disabled = true;
    try {
      await api('/api/cart/add', { method: 'POST', body: { productId: btn.getAttribute('data-add'), qty: 1 } });
      await window.TCGApp.refreshCartBadge();
      if (window.CartDrawer) await window.CartDrawer.open(btn);
      btn.textContent = 'Added ✓';
      setTimeout(() => {
        btn.textContent = 'Add to cart';
        btn.disabled = false;
      }, 900);
    } catch (err) {
      alert(err.message);
      await loadProducts(); // refresh stock numbers
    }
  });
}

let galleryImgs = [];
let galleryIdx = 0;

function showGalleryPhoto(i) {
  const box = document.getElementById('gallery');
  galleryIdx = (i + galleryImgs.length) % galleryImgs.length;
  box.querySelector('.gallery-main').src = galleryImgs[galleryIdx];
  box.querySelectorAll('[data-idx]').forEach((x) => x.classList.toggle('active', Number(x.getAttribute('data-idx')) === galleryIdx));
  const many = galleryImgs.length > 1;
  box.querySelector('.gallery-nav.prev').hidden = !many;
  box.querySelector('.gallery-nav.next').hidden = !many;
  box.querySelector('.gallery-counter').textContent = many ? `${galleryIdx + 1} / ${galleryImgs.length}` : '';
}

let galleryReturnFocus = null;
function openGallery(id) {
  const p = ALL.find((x) => x.id === id);
  if (!p) return;
  galleryImgs = p.images && p.images.length ? p.images : [p.image];
  let box = document.getElementById('gallery');
  if (!box) {
    box = document.createElement('div');
    box.id = 'gallery';
    box.className = 'gallery-backdrop';
    box.innerHTML = `<div class="gallery" role="dialog" aria-modal="true" aria-label="Photos">
      <button type="button" class="gallery-close" aria-label="Close">×</button>
      <div class="gallery-stage">
        <button type="button" class="gallery-nav prev" aria-label="Previous photo">‹</button>
        <img class="gallery-main" alt="" />
        <button type="button" class="gallery-nav next" aria-label="Next photo">›</button>
      </div>
      <div class="gallery-title"></div>
      <div class="gallery-counter"></div>
      <div class="gallery-thumbs"></div>
    </div>`;
    document.body.appendChild(box);
    box.addEventListener('click', (e) => {
      if (e.target === box || e.target.closest('.gallery-close')) { box.classList.remove('open'); if (galleryReturnFocus && galleryReturnFocus.focus) galleryReturnFocus.focus(); return; }
      if (e.target.closest('.gallery-nav.prev')) return showGalleryPhoto(galleryIdx - 1);
      if (e.target.closest('.gallery-nav.next')) return showGalleryPhoto(galleryIdx + 1);
      const t = e.target.closest('[data-idx]');
      if (t) showGalleryPhoto(Number(t.getAttribute('data-idx')));
    });
    document.addEventListener('keydown', (e) => {
      if (!box.classList.contains('open')) return;
      if (e.key === 'Escape') box.classList.remove('open');
      if (e.key === 'ArrowLeft') showGalleryPhoto(galleryIdx - 1);
      if (e.key === 'ArrowRight') showGalleryPhoto(galleryIdx + 1);
    });
    // swipe on phones
    let x0 = null;
    box.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
    box.addEventListener('touchend', (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0;
      if (Math.abs(dx) > 40) showGalleryPhoto(galleryIdx + (dx < 0 ? 1 : -1));
      x0 = null;
    });
  }
  box.querySelector('.gallery-main').alt = p.title;
  box.querySelector('.gallery-title').textContent = p.title;
  box.querySelector('.gallery-thumbs').innerHTML = galleryImgs.length > 1
    ? galleryImgs.map((u, i) => `<button type="button" data-idx="${i}"><img src="${escapeHtml(u)}" alt="Photo ${i + 1}" /></button>`).join('')
    : '';
  showGalleryPhoto(0);
  box.classList.add('open');
  galleryReturnFocus = document.activeElement;
  const closeBtn = box.querySelector('.gallery-close');
  if (closeBtn) closeBtn.focus();
  if (!box.dataset.a11yTrap) {
    box.dataset.a11yTrap = '1';
    box.addEventListener('keydown', (e) => {
      if (!box.classList.contains('open')) return;
      if (e.key === 'Escape') {
        box.classList.remove('open');
        if (galleryReturnFocus && galleryReturnFocus.focus) galleryReturnFocus.focus();
        return;
      }
      if (e.key !== 'Tab') return;
      const list = [...box.querySelectorAll('button, [href], input, [tabindex]:not([tabindex="-1"])')].filter((el) => !el.disabled && el.offsetParent !== null);
      if (!list.length) return;
      const i = list.indexOf(document.activeElement);
      if (e.shiftKey && (i <= 0)) { e.preventDefault(); list[list.length - 1].focus(); }
      else if (!e.shiftKey && (i === list.length - 1 || i === -1)) { e.preventDefault(); list[0].focus(); }
    });
  }
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

document.addEventListener('DOMContentLoaded', async () => {
  wire();
  refreshTabUi();
  showHero();
  await showModeBanner();
  await loadProducts();
});
})();
