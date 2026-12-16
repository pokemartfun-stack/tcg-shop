(function () {
  const $ = (s) => document.querySelector(s);
  const CAT = window.TCGCategories;
  // Category dropdown for a card row: the 4 shop categories, grouped by the shop tab they appear in.
  // Royal Mail Tracked 48 sizes (filled from the server's list when settings load)
  let BANDS = [{ id: 'Large Letter' }, { id: 'Small Parcel' }];
  function bandOptions(current) {
    return BANDS.map((b) => `<option${b.id === current ? ' selected' : ''}>${esc(b.id)}</option>`).join('');
  }
  function catOptions(current) {
    const cur = CAT.normaliseCategory(current);
    return CAT.TABS.map((t) => `<optgroup label="${esc(t.label)} tab">${t.categories.map((c) =>
      `<option${c === cur ? ' selected' : ''}>${esc(c)}</option>`).join('')}</optgroup>`).join('');
  }
  // Signed in = the HttpOnly `admin` cookie (JavaScript never sees it). Changes also send this CSRF
  // token, kept in memory only and fetched again from /api/admin/session after a reload.
  let csrf = '';
  try { sessionStorage.removeItem('adminToken'); } catch { /* old versions stored the token here */ }

  function msg(text, ok) {
    const el = $('#msg');
    el.textContent = text || '';
    el.className = ok ? 'ok' : 'err';
    if (text) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  async function api(method, url, body) {
    const res = await fetch('/api/admin' + url, {
      method,
      headers: {
        ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
      },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) showLogin();
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (HTTP ${res.status}${res.status === 413 ? ': file too large' : ''})`);
      err.data = data;
      throw err;
    }
    return data;
  }

  function syncNote(d) {
    if (d.githubError) return ' (saved live, but GitHub save failed: ' + d.githubError + ')';
    return d.github ? ' (saved to GitHub)' : '';
  }

  function showLogin() {
    csrf = '';
    $('#panel').hidden = true;
    $('#login-box').hidden = false;
    const pwForm = $('#login-form');
    const otpForm = $('#login-2fa-form');
    const bakForm = $('#login-backup-form');
    if (pwForm) pwForm.hidden = false;
    if (otpForm) otpForm.hidden = true;
    if (bakForm) bakForm.hidden = true;
    const pw = $('#pw');
    if (pw) pw.value = '';
  }

  async function showPanel() {
    const st = await api('GET', '/status');
    $('#sync').textContent = st.github
      ? 'Changes save to GitHub: ' + st.github.repo
      : 'GitHub sync OFF – changes are lost when the server restarts';
    $('#login-box').hidden = true;
    $('#panel').hidden = false;
    await Promise.all([render(), loadSettings()]);
    document.dispatchEvent(new CustomEvent('admin:ready'));
  }

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // shared with admin-sales.js (Sales section)
  function setCsrf(t) {
    csrf = t || '';
  }
  window.TCGAdmin = { api, msg, syncNote, esc, signedIn: () => Boolean(csrf), setCsrf, showPanel, showLogin };

  let LAST = [];

  async function render() {
    LAST = await api('GET', '/products');
    const oos = LAST.filter((p) => p.stock < 1);
    $('#count').textContent = LAST.length;
    $('#oos-count').textContent = oos.length ? oos.length + ' out of stock' : 'all in stock';
    const onlyOos = $('#only-oos').checked;
    // out-of-stock first so they're easy to spot
    const rows = LAST.slice().sort((a, b) => (a.stock < 1 ? 0 : 1) - (b.stock < 1 ? 0 : 1))
      .filter((p) => !onlyOos || p.stock < 1);
    $('#rows').innerHTML = rows.map((p) => `
      <tr data-id="${esc(p.id)}" class="${p.stock < 1 ? 'out' : ''}">
        <td class="col-check"><input type="checkbox" class="rowcheck" aria-label="Select ${esc(p.title)}" /></td>
        <td class="rowphotos" data-label="Photos">
          <div class="thumbs">${(() => { const imgs = p.images && p.images.length ? p.images : [p.image]; const n = imgs.length; return imgs.map((u, i) => `
            <span class="t${i === 0 ? ' cover' : ''}"><img src="${esc(u)}" alt="" loading="lazy" title="${i === 0 ? 'Cover photo' : 'Photo ' + (i + 1)}" />${u.startsWith('/images/') && n <= 1 ? '' : `<button type="button" class="rm" data-act="rmimg" data-idx="${i}" title="Remove photo">×</button>`}
              ${n > 1 ? `<span class="ord">${i > 0 ? `<button type="button" data-act="mvimg" data-idx="${i}" data-dir="-1" title="Move left">◀</button>` : ''}${i > 0 ? `<button type="button" data-act="cover" data-idx="${i}" title="Set as cover">★</button>` : '<em>cover</em>'}${i < n - 1 ? `<button type="button" data-act="mvimg" data-idx="${i}" data-dir="1" title="Move right">▶</button>` : ''}</span>` : ''}</span>`).join(''); })()}</div>
          <label class="btnlike photo-upload">Upload photo(s)<input type="file" multiple data-act="addimg" accept="image/jpeg,image/png,image/webp,.heic,.heif,.jpg,.jpeg,.png,.webp" /></label>
        </td>
        <td class="col-id" data-label="ID">${esc(p.id)}</td>
        <td class="col-title" data-label="Title">${esc(p.title)} ${p.stock < 1 ? '<span class="oos">OUT OF STOCK</span>' : ''}<br><small>${esc(p.condition)}</small>
          <br><label class="postlbl">Postage <select class="post" data-f="postage_band" aria-label="Postage size" title="Royal Mail Tracked 48 size${p.postage_size ? ' (Vinted size: ' + esc(p.postage_size) + ')' : ''}">${bandOptions(p.postage_band)}</select></label></td>
        <td class="col-cat" data-label="Category (shop tab)">
          <label>Category (shop tab)
            <select class="cat" data-f="category" aria-label="Category (shop tab)" title="Category — decides the shop tab">${catOptions(p.category)}</select>
          </label>
          <span class="saved-flash" aria-live="polite"></span>
        </td>
        <td class="col-price" data-label="Price £ / cost £"><input class="small" type="number" step="0.01" min="0" data-f="price_gbp" value="${p.price_gbp}" aria-label="Price £" />
          <label class="costlbl">Cost £<input class="small" type="number" step="0.01" min="0" data-f="cost_gbp" value="${p.cost_gbp != null ? p.cost_gbp : ''}" placeholder="—" aria-label="Cost price £ (private)" title="What you paid for it — only you see this; used for profit in Sales" /></label></td>
        <td class="col-qty" data-label="Quantity"><input class="small" type="number" step="1" min="0" data-f="stock" value="${p.stock}" /></td>
        <td class="stockctl" data-label="Quick restock">
          <button class="ghost" data-act="delta" data-delta="-1" title="Remove one">−1</button>
          <button class="ghost" data-act="delta" data-delta="1" title="Add one">+1</button>
          <input class="tiny" type="number" min="1" step="1" value="5" data-f="restock" aria-label="Restock amount" />
          <button data-act="restock">Restock +N</button>
        </td>
        <td class="col-actions"><button data-act="save">Save</button> <button class="danger" data-act="del">Remove</button></td>
      </tr>`).join('') || '<tr><td colspan="9">No cards to show.</td></tr>';
    const selAll = $('#stock-select-all');
    if (selAll) selAll.checked = false;
  }

  $('#only-oos').addEventListener('change', render);

  $('#fix-order').addEventListener('click', async () => {
    const btn = $('#fix-order');
    btn.disabled = true;
    try {
      const d = await api('POST', '/photos/fix-order');
      let t = d.changed ? `Photo order fixed on ${d.changed} card(s) — the first photo from your JSON is now the cover.` : 'All cards already have their photos in JSON order.';
      if (d.unresolved && d.unresolved.length) t += `\n${d.unresolved.length} card(s) have photos that can't be matched to a photo name (uploaded before this fix): ${d.unresolved.join(', ')}. Re-upload their photos with "Bulk photos for existing cards" (or use ★ Set as cover).`;
      if (d.noPhotoNames && d.noPhotoNames.length) t += `\n${d.noPhotoNames.length} card(s) have no stored photo names (not from a Vinted JSON): ${d.noPhotoNames.join(', ')} — use ★ Set as cover on those.`;
      msg(t + syncNote(d), !(d.unresolved && d.unresolved.length));
      await render();
    } catch (err) { msg(err.message); }
    finally { btn.disabled = false; }
  });

  // Per-card "Upload photo(s)"
  $('#rows').addEventListener('change', async (e) => {
    const input = e.target.closest('input[data-act=addimg]');
    if (!input || !input.files.length) return;
    const id = input.closest('tr').dataset.id;
    const fd = new FormData();
    imagesOnly([...input.files]).forEach((f) => fd.append('photos', f, f.name));
    msg('Uploading photos for ' + id + '…', true);
    try {
      const d = await api('POST', '/products/' + encodeURIComponent(id) + '/images', fd);
      msg('Photos added to ' + id + syncNote(d) + (d.warnings && d.warnings.length ? '\n' + d.warnings.join('\n') : ''), true);
      await render();
    } catch (err) { msg(err.message); }
  });

  $('#rows').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const tr = btn.closest('tr');
    const id = tr.dataset.id;
    const act = btn.dataset.act;
    btn.disabled = true;
    try {
      if (act === 'cover' || act === 'mvimg') {
        const p = LAST.find((x) => x.id === id);
        const imgs = (p.images && p.images.length ? p.images : [p.image]).slice();
        const i = Number(btn.dataset.idx);
        const j = act === 'cover' ? 0 : i + Number(btn.dataset.dir);
        const [moved] = imgs.splice(i, 1);
        imgs.splice(j, 0, moved);
        const d = await api('PATCH', '/products/' + encodeURIComponent(id), { images: imgs, image: imgs[0] });
        msg((act === 'cover' ? 'New cover photo for ' : 'Photo order updated for ') + id + syncNote(d), true);
      } else if (act === 'rmimg') {
        const p = LAST.find((x) => x.id === id);
        const imgs = (p.images || [p.image]).filter((_, i) => i !== Number(btn.dataset.idx));
        const d = await api('PATCH', '/products/' + encodeURIComponent(id), { images: imgs, image: imgs[0] || '' });
        msg('Photo removed from ' + id + syncNote(d), true);
      } else if (act === 'del') {
        if (!confirm('Remove ' + id + ' from the shop?')) return;
        const d = await api('DELETE', '/products/' + encodeURIComponent(id));
        msg('Removed ' + id + syncNote(d), true);
      } else if (act === 'delta' || act === 'restock') {
        const delta = act === 'delta' ? Number(btn.dataset.delta) : Math.floor(Number(tr.querySelector('[data-f=restock]').value));
        if (!Number.isInteger(delta) || delta === 0) return msg('Enter a whole number to restock');
        const d = await api('POST', '/products/' + encodeURIComponent(id) + '/stock', { delta });
        msg(id + ' now has ' + d.product.stock + ' in stock' + syncNote(d), true);
      } else if (act === 'save') {
        const body = {
          price_gbp: Number(tr.querySelector('[data-f=price_gbp]').value),
          stock: Number(tr.querySelector('[data-f=stock]').value),
          category: tr.querySelector('[data-f=category]').value,
          postage_band: tr.querySelector('[data-f=postage_band]').value,
          cost_gbp: tr.querySelector('[data-f=cost_gbp]').value, // blank = no cost price
        };
        const d = await api('PATCH', '/products/' + encodeURIComponent(id), body);
        msg('Updated ' + id + ' (£' + d.product.price_gbp.toFixed(2) + (d.product.cost_gbp != null ? ', cost £' + d.product.cost_gbp.toFixed(2) : '') + ', ' + d.product.stock + ' in stock, ' + d.product.category + ', ' + d.product.postage_band + ' postage)' + syncNote(d), true);
      }
      await render();
    } catch (err) { msg(err.message); }
    finally { btn.disabled = false; }
  });

  // Enter in the quantity box = Save
  $('#rows').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('input')) {
      e.preventDefault();
      const tr = e.target.closest('tr');
      tr.querySelector(e.target.dataset.f === 'restock' ? '[data-act=restock]' : '[data-act=save]').click();
    }
  });

  function tabLabel(category) {
    const tab = CAT.getTab(CAT.tabForCategory(category));
    return (tab && tab.label) || 'Cards & Lots';
  }

  function flashSaved(tr) {
    const flash = tr.querySelector('.saved-flash');
    if (!flash) return;
    flash.textContent = 'Saved';
    flash.classList.add('on');
    clearTimeout(flash._t);
    flash._t = setTimeout(() => flash.classList.remove('on'), 2500);
  }

  // Category (shop tab) on a stock row saves as soon as it changes (PATCH /products/:id).
  async function saveRowCategory(tr, category, { silent } = {}) {
    const id = tr.dataset.id;
    const d = await api('PATCH', '/products/' + encodeURIComponent(id), { category });
    const p = LAST.find((x) => x.id === id);
    if (p) p.category = d.product.category;
    flashSaved(tr);
    if (!silent) {
      msg('Moved ' + id + ' to ' + d.product.category + ' (' + tabLabel(d.product.category) + ' tab)' + syncNote(d), true);
    }
    return d;
  }

  $('#rows').addEventListener('change', async (e) => {
    const sel = e.target.closest('select[data-f=category]');
    if (!sel) return;
    const tr = sel.closest('tr');
    sel.disabled = true;
    try {
      await saveRowCategory(tr, sel.value);
    } catch (err) { msg(err.message); }
    finally { sel.disabled = false; }
  });

  $('#stock-select-all').addEventListener('change', (e) => {
    document.querySelectorAll('#rows input.rowcheck').forEach((c) => { c.checked = e.target.checked; });
  });

  $('#bulk-move').addEventListener('click', async () => {
    const checked = [...document.querySelectorAll('#rows tr[data-id] input.rowcheck:checked')];
    const category = $('#bulk-category').value;
    if (!checked.length) return msg('Tick one or more items first');
    if (!category) return msg('Pick a category to move them to');
    const btn = $('#bulk-move');
    btn.disabled = true;
    let ok = 0;
    try {
      for (const box of checked) {
        const tr = box.closest('tr');
        await saveRowCategory(tr, category, { silent: true });
        ok += 1;
      }
      msg('Moved ' + ok + ' item' + (ok === 1 ? '' : 's') + ' to ' + category + ' (' + tabLabel(category) + ' tab)', true);
      await render();
    } catch (err) {
      msg((ok ? ('Moved ' + ok + ', then ') : '') + err.message);
      await render();
    } finally {
      btn.disabled = false;
    }
  });

  function previewBanner() {
    const f = $('#settings-form');
    const pv = $('#banner-preview');
    pv.textContent = (f.shop_name.value || 'Po-ke Mart Fun') + (f.tagline.value ? ' — ' + f.tagline.value : '');
    const url = f.banner_image.value.trim();
    const showText = f.show_banner_text.checked;
    pv.classList.toggle('no-text', !showText);
    // no tint unless the text is shown (matches the shop)
    pv.style.backgroundImage = /^(https?:\/\/|\/)[^"'()\s\\]*$/i.test(url)
      ? (showText ? `linear-gradient(90deg,#0009,#0000 70%),url("${encodeURI(url)}")` : `url("${encodeURI(url)}")`)
      : '';
    const nm = $('#logo-nav-name');
    if (nm) nm.textContent = f.shop_name.value || 'Po-ke Mart Fun';
  }

  async function loadSettings() {
    const st = await api('GET', '/settings');
    const f = $('#settings-form');
    f.shop_name.value = st.shop_name || '';
    f.tagline.value = st.tagline || '';
    f.banner_image.value = st.banner_image || '';
    f.show_banner_text.checked = Boolean(st.show_banner_text);
    previewLogo(st.logo_image || '/images/logo.png');
    previewBanner();
    previewBackground(st.background_image || '');
    loadPostage(st);
  }

  // ---- Postage (Royal Mail Tracked 48): price per size + optional free-postage threshold ----
  function loadPostage(st) {
    if (Array.isArray(st.postage_bands) && st.postage_bands.length) {
      BANDS = st.postage_bands;
      $('#add-postage').innerHTML = bandOptions(BANDS[0].id);
    }
    const p = st.postage || {};
    $('#postage-bands').innerHTML = BANDS.map((b) => `
      <tr><td><strong>${esc(b.id)}</strong></td><td class="hint">${esc(b.limits || '')}</td>
      <td><input type="number" min="0" max="100" step="0.01" required data-band="${esc(b.id)}" value="${p.bands && p.bands[b.id] ? Number(p.bands[b.id].price).toFixed(2) : ''}" aria-label="${esc(b.id)} price" /></td></tr>`).join('');
    $('#free-over-enabled').checked = Boolean(p.free_over_enabled);
    $('#free-over').value = p.free_over != null ? Number(p.free_over).toFixed(2) : '50.00';
    $('#free-over').disabled = !p.free_over_enabled;
  }
  // New product: suggest the usual size for the category (cards + card lots = Large Letter, sealed / accessories = Small Parcel)
  $('#add-category').addEventListener('change', (e) => {
    $('#add-postage').value = ['Trading cards', 'Trading card lots'].includes(e.target.value) ? 'Large Letter' : 'Small Parcel';
  });
  $('#free-over-enabled').addEventListener('change', (e) => { $('#free-over').disabled = !e.target.checked; });
  $('#postage-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const bands = {};
    document.querySelectorAll('#postage-bands [data-band]').forEach((i) => { bands[i.dataset.band] = { price: i.value }; });
    const body = { postage: { bands, free_over_enabled: $('#free-over-enabled').checked, free_over: $('#free-over').value || '0' } };
    const out = $('#postage-result');
    try {
      const d = await api('PUT', '/settings', body);
      const q = d.settings.postage;
      out.className = 'result ok';
      out.textContent = 'Postage saved: ' + BANDS.map((b) => `${b.id} £${q.bands[b.id].price.toFixed(2)}`).join(', ') +
        (q.free_over_enabled ? ` · free over £${q.free_over.toFixed(2)}` : ' · no free postage') + syncNote(d);
      loadPostage({ ...d.settings, postage_bands: BANDS });
    } catch (err) { out.className = 'result err'; out.textContent = err.message; }
  });

  // ---- Banner / background accept GIF too (kept animated server-side, max 8 MB) ----
  const SITE_IMG = /\.(jpe?g|png|webp|heic|heif|gif)$/i;
  const GIF_MAX = 8 * 1024 * 1024;
  function siteImgProblem(file) {
    if (!SITE_IMG.test(file.name)) return `${file.name}: please use a JPG, PNG, WebP, HEIC or GIF image`;
    if (/\.gif$/i.test(file.name) && file.size > GIF_MAX) return `${file.name}: GIF is ${(file.size / 1048576).toFixed(1)} MB — please keep GIFs under 8 MB`;
    return '';
  }
  function gifNote(d) {
    if (d.format !== 'gif') return '';
    return d.animated ? ` — animated GIF, ${d.frames} frames kept` : ' — GIF';
  }

  // ---- Page background (stored as /images/background.jpg or .gif in the repo) ----
  function previewBackground(url) {
    const ok = /^(https?:\/\/|\/)[^"'()\s\\]*$/i.test(url || '');
    $('#bg-preview-img').style.backgroundImage = ok ? `url("${encodeURI(url)}")` : '';
    $('#bg-preview-img').hidden = !ok;
    $('#bg-preview-tile').hidden = !ok;
    $('#bg-preview-none').hidden = ok;
    $('#bg-restore').hidden = ok;
    $('#bg-remove').hidden = !ok;
  }
  function bgResult(text, ok) {
    const el = $('#bg-result');
    el.textContent = text || '';
    el.className = 'result ' + (ok ? 'ok' : 'err');
  }
  async function uploadBackground(file) {
    if (!file) return;
    const bgProblem = siteImgProblem(file);
    if (bgProblem) return bgResult(bgProblem);
    if (!/\.hei[cf]$/i.test(file.name)) { // instant local preview (browsers can't show HEIC)
      previewBackground('/');
      $('#bg-preview-img').style.backgroundImage = `url("${URL.createObjectURL(file)}")`;
    }
    bgResult('Uploading background…', true);
    const fd = new FormData();
    fd.append('background', file, file.name);
    try {
      const d = await api('POST', '/settings/background', fd);
      previewBackground(d.settings.background_image);
      bgResult(`Background saved (${Math.round(d.bytes / 1024)} KB${gifNote(d)})` + syncNote(d) + ' — live on the shop now.', !d.githubError);
    } catch (err) {
      bgResult('Background upload failed: ' + err.message);
      loadSettings().catch(() => {});
    }
  }
  $('#bg-file').addEventListener('change', (e) => { uploadBackground(e.target.files[0]); e.target.value = ''; });
  const bgdrop = $('#bg-drop');
  ['dragenter', 'dragover'].forEach((ev) => bgdrop.addEventListener(ev, (e) => { e.preventDefault(); bgdrop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => bgdrop.addEventListener(ev, (e) => { e.preventDefault(); bgdrop.classList.remove('over'); }));
  bgdrop.addEventListener('drop', (e) => uploadBackground([...(e.dataTransfer.files || [])].find((f) => SITE_IMG.test(f.name)) || e.dataTransfer.files[0]));
  $('#bg-remove').addEventListener('click', async () => {
    if (!confirm('Remove the page background and go back to the plain dark page? (The image stays saved, so you can turn it back on.)')) return;
    try {
      const d = await api('DELETE', '/settings/background');
      previewBackground('');
      bgResult('Background removed' + syncNote(d), true);
    } catch (err) { bgResult(err.message); }
  });
  $('#bg-restore').addEventListener('click', async () => {
    try {
      const d = await api('POST', '/settings/background/restore');
      previewBackground(d.settings.background_image);
      bgResult('Background turned back on' + syncNote(d), true);
    } catch (err) { bgResult(err.message); }
  });

  $('#settings-form').addEventListener('input', previewBanner);

  // ---- Shop logo (stored as /images/logo.png, or logo.gif, in the repo; favicon follows) ----
  function previewLogo(url) {
    const ok = /^(https?:\/\/|\/|blob:)[^"'()\s\\<>]*$/i.test(url || '');
    if (!ok) return;
    $('#logo-preview').src = url;
    $('#logo-nav-demo').src = url;
  }
  function logoResult(text, ok) {
    const el = $('#logo-result');
    el.textContent = text || '';
    el.className = 'result ' + (ok ? 'ok' : 'err');
  }
  async function uploadLogo(file) {
    if (!file) return;
    const problem = siteImgProblem(file);
    if (problem) return logoResult(problem);
    if (!/\.hei[cf]$/i.test(file.name)) previewLogo(URL.createObjectURL(file));
    logoResult('Uploading logo…', true);
    const fd = new FormData();
    fd.append('logo', file, file.name);
    try {
      const d = await api('POST', '/settings/logo', fd);
      previewLogo(d.settings.logo_image);
      logoResult(`Logo saved (${Math.round(d.bytes / 1024)} KB${gifNote(d)}) + browser tab icon updated` + syncNote(d) + ' — live on the shop now.', !d.githubError);
    } catch (err) {
      logoResult('Logo upload failed: ' + err.message);
      loadSettings().catch(() => {});
    }
  }
  $('#logo-file').addEventListener('change', (e) => { uploadLogo(e.target.files[0]); e.target.value = ''; });
  const ldrop = $('#logo-drop');
  ['dragenter', 'dragover'].forEach((ev) => ldrop.addEventListener(ev, (e) => { e.preventDefault(); ldrop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => ldrop.addEventListener(ev, (e) => { e.preventDefault(); ldrop.classList.remove('over'); }));
  ldrop.addEventListener('drop', (e) => uploadLogo([...(e.dataTransfer.files || [])].find((f) => SITE_IMG.test(f.name)) || e.dataTransfer.files[0]));
  $('#logo-reset').addEventListener('click', async () => {
    if (!confirm('Go back to the default Poke Mart logo?')) return;
    try {
      const d = await api('DELETE', '/settings/logo');
      previewLogo(d.settings.logo_image);
      logoResult('Default logo restored (browser tab icon too)' + syncNote(d), true);
    } catch (err) { logoResult(err.message); }
  });

  // ---- Banner image upload (stored as /images/banner.jpg, or banner.gif for GIFs, in the repo) ----
  function bannerResult(text, ok) {
    const el = $('#banner-result');
    el.textContent = text || '';
    el.className = 'result ' + (ok ? 'ok' : 'err');
  }

  async function uploadBanner(file) {
    if (!file) return;
    const bannerProblem = siteImgProblem(file);
    if (bannerProblem) return bannerResult(bannerProblem);
    // instant local preview (browsers can't show HEIC; the server preview follows)
    if (!/\.hei[cf]$/i.test(file.name)) {
      const local = URL.createObjectURL(file);
      $('#banner-preview').style.backgroundImage = `linear-gradient(90deg,#000a,#0003),url("${local}")`;
    }
    bannerResult('Uploading banner…', true);
    const fd = new FormData();
    fd.append('banner', file, file.name);
    try {
      const d = await api('POST', '/settings/banner', fd);
      $('#settings-form').banner_image.value = d.settings.banner_image;
      previewBanner();
      bannerResult(`Banner saved (${Math.round(d.bytes / 1024)} KB${gifNote(d)})` + syncNote(d) + ' — live on the shop now.', !d.githubError);
    } catch (err) {
      bannerResult('Banner upload failed: ' + err.message);
      previewBanner();
    }
  }

  $('#banner-file').addEventListener('change', (e) => { uploadBanner(e.target.files[0]); e.target.value = ''; });
  const bdrop = $('#banner-drop');
  ['dragenter', 'dragover'].forEach((ev) => bdrop.addEventListener(ev, (e) => { e.preventDefault(); bdrop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => bdrop.addEventListener(ev, (e) => { e.preventDefault(); bdrop.classList.remove('over'); }));
  bdrop.addEventListener('drop', (e) => uploadBanner([...(e.dataTransfer.files || [])].find((f) => SITE_IMG.test(f.name)) || e.dataTransfer.files[0]));
  $('#banner-remove').addEventListener('click', async () => {
    if (!confirm('Remove the banner image and go back to the coloured pattern?')) return;
    try {
      const d = await api('DELETE', '/settings/banner');
      $('#settings-form').banner_image.value = '';
      previewBanner();
      bannerResult('Banner image removed' + syncNote(d), true);
    } catch (err) { bannerResult(err.message); }
  });
  $('#settings-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target).entries());
    body.show_banner_text = e.target.show_banner_text.checked; // unchecked boxes are not in FormData
    try {
      const d = await api('PUT', '/settings', body);
      msg('Banner saved' + syncNote(d), true);
    } catch (err) { msg(err.message); }
  });

  let pending2fa = '';

  function showPasswordStep() {
    pending2fa = '';
    const pwForm = $('#login-form');
    const otpForm = $('#login-2fa-form');
    const bakForm = $('#login-backup-form');
    if (pwForm) pwForm.hidden = false;
    if (otpForm) otpForm.hidden = true;
    if (bakForm) bakForm.hidden = true;
  }

  function showCodeStep() {
    const pwForm = $('#login-form');
    const otpForm = $('#login-2fa-form');
    const bakForm = $('#login-backup-form');
    if (pwForm) pwForm.hidden = true;
    if (otpForm) otpForm.hidden = false;
    if (bakForm) bakForm.hidden = true;
    const otp = $('#otp');
    if (otp) { otp.value = ''; otp.focus(); }
  }

  function showBackupStep() {
    const otpForm = $('#login-2fa-form');
    const bakForm = $('#login-backup-form');
    if (otpForm) otpForm.hidden = true;
    if (bakForm) bakForm.hidden = false;
    const bak = $('#backup-code');
    if (bak) { bak.value = ''; bak.focus(); }
  }

  window.TCGAdmin.showPasswordStep = showPasswordStep;

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const d = await api('POST', '/login', { password: $('#pw').value });
      $('#pw').value = '';
      if (d.needs2fa && d.pending) {
        pending2fa = d.pending;
        msg('Password accepted. Enter your authenticator code.', true);
        showCodeStep();
        return;
      }
      setCsrf(d.csrf);
      msg('');
      await showPanel();
    } catch (err) { msg(err.message); }
  });

  async function finish2fa(body) {
    const d = await api('POST', '/login/2fa', { pending: pending2fa, ...body });
    pending2fa = '';
    setCsrf(d.csrf);
    showPasswordStep();
    msg('');
    await showPanel();
  }

  const otpForm = $('#login-2fa-form');
  if (otpForm) otpForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await finish2fa({ code: $('#otp').value }); }
    catch (err) { msg(err.message); }
  });
  const bakForm = $('#login-backup-form');
  if (bakForm) bakForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await finish2fa({ backupCode: $('#backup-code').value }); }
    catch (err) { msg(err.message); }
  });
  const useBak = $('#use-backup');
  if (useBak) useBak.addEventListener('click', () => { msg(''); showBackupStep(); });
  const useOtp = $('#use-otp');
  if (useOtp) useOtp.addEventListener('click', () => { msg(''); showCodeStep(); });

  $('#logout').addEventListener('click', async () => {
    try { await api('POST', '/logout'); } catch {}
    showLogin();
  });

  $('#add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = new FormData(e.target);
    const files = imagesOnly(form.getAll('photos').filter((f) => f && f.size));
    form.delete('photos');
    const body = Object.fromEntries(form.entries());
    body.price_gbp = Number(body.price_gbp);
    body.stock = Number(body.stock);
    if (body.cost_gbp === '') delete body.cost_gbp;
    try {
      const d = await api('POST', '/products', body);
      let note = '';
      if (files.length) {
        const fd = new FormData();
        files.forEach((f) => fd.append('photos', f, f.name));
        fd.append('mode', body.image ? 'append' : 'replace');
        try { await api('POST', '/products/' + encodeURIComponent(d.product.id) + '/images', fd); note = ` with ${files.length} photo(s)`; }
        catch (err) { note = ' — but photos failed: ' + err.message; }
      }
      msg('Added ' + d.product.id + note + syncNote(d), !note.includes('failed'));
      e.target.reset();
      await render();
    } catch (err) { msg(err.message); }
  });

  // ---------------- Photos: pickers, drag & drop, matching preview, batched upload ----------------
  const IMG_EXT = /\.(jpe?g|png|webp|heic|heif)$/i;
  const BATCH_FILES = 4;
  const BATCH_BYTES = 30 * 1024 * 1024;
  const stemOf = (p) => String(p || '').split(/[\\/]/).pop().split('?')[0].trim().toLowerCase().replace(/\.[a-z0-9]+$/, '');
  const isUrlRef = (u) => /^(https?:\/\/|\/)/i.test(u) && !/^\/(home|users|mnt|var|tmp)\//i.test(u);
  function imagesOnly(files) { return files.filter((f) => IMG_EXT.test(f.name)); }

  /** Reads every file inside dropped folders (Chrome/Edge/Firefox/Safari). */
  async function filesFromDrop(dt) {
    const entries = [...(dt.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
    if (!entries.length) return [...(dt.files || [])];
    const out = [];
    const walk = async (entry) => {
      if (entry.isFile) {
        await new Promise((res) => entry.file((f) => { out.push(f); res(); }, res));
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        let batch;
        do {
          batch = await new Promise((res) => reader.readEntries(res, () => res([])));
          for (const e of batch) await walk(e);
        } while (batch.length);
      }
    };
    for (const e of entries) await walk(e);
    return out;
  }

  /** Wire a drop zone + "Choose photos" + "Choose whole folder" + clear. Calls onChange(files). */
  function photoPicker(prefix, onChange) {
    let files = [];
    const set = (list, add) => {
      const imgs = imagesOnly(list);
      const skipped = list.length - imgs.length;
      const merged = add ? [...files, ...imgs] : imgs;
      const seen = new Set();
      files = merged.filter((f) => { const k = f.name.toLowerCase() + '|' + f.size; if (seen.has(k)) return false; seen.add(k); return true; });
      onChange(files, skipped);
    };
    const zone = $('#' + prefix + '-drop');
    ['dragenter', 'dragover'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => zone.addEventListener(ev, (e) => { e.preventDefault(); zone.classList.remove('over'); }));
    zone.addEventListener('drop', async (e) => set(await filesFromDrop(e.dataTransfer), true));
    $('#' + prefix + '-photos').addEventListener('change', (e) => { set([...e.target.files], true); e.target.value = ''; });
    $('#' + prefix + '-folder').addEventListener('change', (e) => { set([...e.target.files], true); e.target.value = ''; });
    $('#' + prefix + '-clear-photos').addEventListener('click', () => set([], false));
    return { get: () => files, clear: () => set([], false) };
  }

  function progress(prefix, done, total, text) {
    $('#' + prefix + '-progress').hidden = total === 0;
    $('#' + prefix + '-bar').max = Math.max(1, total);
    $('#' + prefix + '-bar').value = done;
    $('#' + prefix + '-status').textContent = text || `${done} / ${total}`;
  }

  function result(prefix, text, ok) {
    const el = $('#' + prefix + '-result');
    el.textContent = text || '';
    el.className = 'result ' + (ok ? 'ok' : 'err');
    if (text) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function batches(files) {
    const out = [];
    let cur = [], bytes = 0;
    for (const f of files) {
      if (cur.length && (cur.length >= BATCH_FILES || bytes + f.size > BATCH_BYTES)) { out.push(cur); cur = []; bytes = 0; }
      cur.push(f); bytes += f.size;
    }
    if (cur.length) out.push(cur);
    return out;
  }

  /** Send photos in small sequential requests so 100+ photos never hit body limits. */
  async function sendPhotosInBatches(prefix, files) {
    const results = [];
    let done = 0;
    progress(prefix, 0, files.length, `Uploading photos 0 / ${files.length}…`);
    for (const group of batches(files)) {
      const fd = new FormData();
      group.forEach((f) => fd.append('photos', f, f.name));
      try {
        const d = await api('POST', '/photos/bulk', fd);
        results.push(...d.results);
        if (d.githubError) results.push({ name: '(GitHub)', warning: d.githubError });
      } catch (err) {
        group.forEach((f) => results.push({ name: f.name, card: null, error: err.message }));
      }
      done += group.length;
      progress(prefix, done, files.length, `Uploading photos ${done} / ${files.length}…`);
    }
    progress(prefix, done, files.length, `Photos done: ${done} / ${files.length}`);
    return results;
  }

  function photoReport(results) {
    const ok = results.filter((r) => r.card && !r.error);
    const bad = results.filter((r) => r.error);
    const warn = results.filter((r) => r.warning);
    let t = `${ok.length} photo(s) saved.`;
    if (bad.length) t += `\n${bad.length} photo(s) failed:\n` + bad.map((r) => `• ${r.name}: ${r.error}`).join('\n');
    if (warn.length) t += '\n' + warn.map((r) => `⚠ ${r.name}: ${r.warning}`).join('\n');
    return { text: t, ok: !bad.length };
  }

  // ---- JSON + photos import ----
  let importCards = null; // parsed JSON preview: [{ title, stems: [] }]
  let importJsonError = '';
  const importPicker = photoPicker('import', () => renderImportPreview());

  function cardsFromJson(data) {
    const list = Array.isArray(data) ? data : (data && (data.products || data.listings)) || null;
    if (!Array.isArray(list)) throw new Error('The file must contain a list of cards: [ {...}, {...} ]');
    return list.map((it, i) => {
      const refs = [];
      if (it && typeof it === 'object') {
        [it.image, it.photo].forEach((r) => r && refs.push(r));
        [it.images, it.photos].forEach((a) => Array.isArray(a) && refs.push(...a));
      }
      const stems = [...new Set(refs.filter((r) => typeof r === 'string' && r && !isUrlRef(r)).map(stemOf))];
      return { n: i + 1, title: (it && it.title) || `(item ${i + 1})`, stems };
    });
  }

  $('#json-file').addEventListener('change', async (e) => {
    importCards = null; importJsonError = '';
    const f = e.target.files[0];
    result('import', '');
    if (f) {
      try { importCards = cardsFromJson(JSON.parse((await f.text()).replace(/^\uFEFF/, ''))); }
      catch (err) { importJsonError = `${f.name}: ${err.message}`; }
    }
    renderImportPreview();
  });

  function importMatch() {
    const photos = importPicker.get();
    const byStem = new Map(photos.map((f) => [stemOf(f.name), f]));
    const used = new Set();
    const rows = (importCards || []).map((c) => {
      const matched = c.stems.filter((s) => byStem.has(s));
      matched.forEach((s) => used.add(byStem.get(s)));
      return { ...c, matched, missing: c.stems.filter((s) => !byStem.has(s)) };
    });
    // send photos in JSON order (cover photos first) — the server also re-sorts after every batch
    const ordered = [];
    rows.forEach((r) => r.matched.forEach((st) => { const f = byStem.get(st); if (!ordered.includes(f)) ordered.push(f); }));
    return { rows, photos, matchedFiles: ordered, unmatched: photos.filter((f) => !used.has(f)) };
  }

  function renderImportPreview() {
    const box = $('#import-preview');
    if (importJsonError) { box.innerHTML = `<p class="bad"><strong>${esc(importJsonError)}</strong></p>`; return; }
    const m = importMatch();
    if (!importCards && !m.photos.length) { box.innerHTML = ''; return; }
    const noPhotoCards = m.rows.filter((r) => r.stems.length && !r.matched.length).length;
    let h = `<p><strong>${importCards ? m.rows.length + ' card(s) in file' : 'No JSON chosen yet'}</strong> · ${m.photos.length} photo(s) selected`;
    if (importCards) h += ` · <span class="good">${m.matchedFiles.length} matched</span> · <span class="${m.unmatched.length ? 'bad' : ''}">${m.unmatched.length} unmatched photo(s)</span> · <span class="${noPhotoCards ? 'bad' : ''}">${noPhotoCards} card(s) with no photo</span>`;
    h += '</p>';
    if (importCards) {
      h += '<table><thead><tr><th>#</th><th>Card</th><th>Photos</th><th>Missing</th></tr></thead><tbody>' +
        m.rows.map((r) => `<tr><td>${r.n}</td><td>${esc(r.title)}</td>
          <td class="${r.stems.length && r.matched.length === r.stems.length ? 'good' : r.stems.length ? 'bad' : ''}">${r.matched.length} / ${r.stems.length}</td>
          <td class="bad">${esc(r.missing.join(', '))}</td></tr>`).join('') + '</tbody></table>';
    }
    if (importCards && m.unmatched.length) h += `<p class="bad">Not used by any card: ${esc(m.unmatched.map((f) => f.name).join(', '))}</p>`;
    box.innerHTML = h;
  }

  $('#upload-btn').addEventListener('click', async () => {
    const btn = $('#upload-btn');
    const f = $('#json-file').files[0];
    result('import', '');
    if (!f) return result('import', 'Choose a .json file first (step 1).');
    if (importJsonError) return result('import', importJsonError);
    const mode = document.querySelector('input[name=mode]:checked').value;
    if (mode === 'replace' && !confirm(`Replace ALL cards with the ${(importCards || []).length} in this file?`)) return;
    const m = importMatch();
    btn.disabled = true;
    try {
      progress('import', 0, 1, 'Uploading cards…');
      const fd = new FormData();
      fd.append('mode', mode);
      fd.append('photos_follow', m.matchedFiles.length ? '1' : '');
      const importCat = $('#import-category') && $('#import-category').value;
      if (importCat) fd.append('category', importCat);
      fd.append('file', f, f.name);
      let d;
      try {
        d = await api('POST', '/upload', fd);
      } catch (err) {
        progress('import', 0, 0);
        return result('import', 'Upload failed:\n' + err.message);
      }
      let text = `Cards: ${d.added} added, ${d.updated} updated, ${d.total} in shop` + syncNote(d);
      if (d.errors && d.errors.length) text += `\n\n${d.errors.length} item(s) skipped:\n` + d.errors.map((e) => `• #${e.item} ${e.title}: ${e.error}`).join('\n');
      const warn = (d.warnings || []);
      let ok = !(d.errors && d.errors.length);
      if (m.matchedFiles.length) {
        const rep = photoReport(await sendPhotosInBatches('import', m.matchedFiles));
        text += '\n\n' + rep.text;
        ok = ok && rep.ok;
      } else {
        progress('import', 1, 1, 'Done');
      }
      if (m.unmatched.length) text += `\n\nNot uploaded (no card uses them): ${m.unmatched.map((x) => x.name).join(', ')}`;
      if (warn.length) text += '\n\n' + warn.map((w) => '⚠ ' + w).join('\n');
      result('import', text, ok);
      msg(ok ? 'Import finished' : 'Import finished with problems — see the details in the upload section', ok);
      $('#json-file').value = '';
      importCards = null;
      importPicker.clear();
      await render();
    } finally {
      btn.disabled = false;
    }
  });

  // ---- Bulk photos for existing cards ----
  const bulkPicker = photoPicker('bulk', () => renderBulkPreview());
  function bulkMatch() {
    return bulkPicker.get().map((f) => {
      const st = stemOf(f.name);
      const card = LAST.find((p) => (p.photo_files || []).includes(st)) || LAST.find((p) => p.id.toLowerCase() === st);
      return { file: f, card };
    });
  }
  function renderBulkPreview() {
    const rows = bulkMatch();
    const box = $('#bulk-preview');
    if (!rows.length) { box.innerHTML = ''; return; }
    const matched = rows.filter((r) => r.card);
    const cards = new Set(matched.map((r) => r.card.id));
    box.innerHTML = `<p><strong>${rows.length} photo(s) selected</strong> · <span class="good">${matched.length} matched to ${cards.size} card(s)</span> · <span class="${rows.length - matched.length ? 'bad' : ''}">${rows.length - matched.length} unmatched (will be skipped)</span></p>` +
      '<table><tbody>' + rows.map((r) => `<tr><td>${esc(r.file.name)}</td><td class="${r.card ? 'good' : 'bad'}">${r.card ? '→ ' + esc(r.card.title) : 'no matching card'}</td></tr>`).join('') + '</tbody></table>';
  }
  $('#bulk-btn').addEventListener('click', async () => {
    const rows = bulkMatch();
    result('bulk', '');
    if (!rows.length) return result('bulk', 'Choose or drop some photos first.');
    const send = rows.filter((r) => r.card).map((r) => r.file);
    if (!send.length) return result('bulk', 'None of these photos match a card. Name them after the photo names in your JSON, or after the card ID.');
    $('#bulk-btn').disabled = true;
    try {
      const rep = photoReport(await sendPhotosInBatches('bulk', send));
      const skipped = rows.filter((r) => !r.card).map((r) => r.file.name);
      result('bulk', rep.text + (skipped.length ? `\nSkipped (no matching card): ${skipped.join(', ')}` : ''), rep.ok);
      bulkPicker.clear();
      await render();
    } finally {
      $('#bulk-btn').disabled = false;
    }
  });

  // Still signed in from before a reload? The cookie decides; this also gets the CSRF token back.
  fetch('/api/admin/session', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => { if (d && d.csrf) { setCsrf(d.csrf); return showPanel(); } return null; })
    .catch(showLogin);
})();
