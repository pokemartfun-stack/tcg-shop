// Postage prices come from the shop settings (admin), so this page never goes out of date.
(function () {
  fetch('/api/settings').then(function (r) { return r.json(); }).then(function (s) {
    var p = s && s.postage; if (!p || !p.bands) return;
    var gbp = function (n) { return '£' + Number(n).toFixed(2); };
    document.querySelectorAll('[data-postage-band]').forEach(function (el) {
      var b = p.bands[el.getAttribute('data-postage-band')];
      if (b && Number.isFinite(Number(b.price))) el.textContent = gbp(b.price);
    });
    var f = document.querySelector('[data-free-over]');
    if (f && p.free_over_enabled && Number(p.free_over) > 0) { f.textContent = ' Right now, postage is free on orders over ' + gbp(p.free_over) + '.'; f.hidden = false; }
  }).catch(function () {});
})();
