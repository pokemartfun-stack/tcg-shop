(function () {
const { api, formatGbp } = window.TCG;

async function refreshCartBadge() {
  try {
    const cart = await api('/api/cart');
    const el = document.querySelectorAll('[data-cart-count]');
    el.forEach((node) => {
      node.textContent = String(cart.count || 0);
      node.hidden = !cart.count;
    });
  } catch {
    /* ignore */
  }
}

async function refreshAuthUI() {
  try {
    const { user } = await api('/api/auth/me');
    const guest = document.querySelectorAll('[data-auth-guest]');
    const signed = document.querySelectorAll('[data-auth-user]');
    const nameEls = document.querySelectorAll('[data-user-name]');
    if (user) {
      guest.forEach((n) => (n.hidden = true));
      signed.forEach((n) => (n.hidden = false));
      nameEls.forEach((n) => (n.textContent = user.name || user.email));
    } else {
      guest.forEach((n) => (n.hidden = false));
      signed.forEach((n) => (n.hidden = true));
    }
  } catch {
    /* ignore */
  }
}

let modalReturnFocus = null;

function focusables(root) {
  return [...root.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter((el) => {
    if (el.closest('[hidden]')) return false;
    const cs = window.getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  });
}

function openModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  modalReturnFocus = document.activeElement;
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
  const first = focusables(el)[0];
  if (first) first.focus();
}
function closeModal(id) {
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
  if (modalReturnFocus && modalReturnFocus.focus) modalReturnFocus.focus();
}

function wireAuthModal() {
  const backdrop = document.getElementById('auth-modal');
  if (!backdrop) return;

  document.querySelectorAll('[data-open-auth]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.getAttribute('data-open-auth') || 'login';
      setAuthTab(tab);
      openModal('auth-modal');
    });
  });
  document.querySelectorAll('[data-close-auth]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal('auth-modal'));
  });
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop) closeModal('auth-modal');
  });
  backdrop.addEventListener('keydown', (e) => {
    if (!backdrop.classList.contains('open')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      closeModal('auth-modal');
      return;
    }
    if (e.key !== 'Tab') return;
    const list = focusables(backdrop);
    if (!list.length) return;
    const i = list.indexOf(document.activeElement);
    if (e.shiftKey && (i <= 0)) { e.preventDefault(); list[list.length - 1].focus(); }
    else if (!e.shiftKey && (i === list.length - 1 || i === -1)) { e.preventDefault(); list[0].focus(); }
  });

  document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => setAuthTab(btn.getAttribute('data-auth-tab')));
  });

  const loginForm = document.getElementById('login-form');
  const registerForm = document.getElementById('register-form');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = document.getElementById('login-error');
      err.textContent = '';
      const fd = new FormData(loginForm);
      try {
        await api('/api/auth/login', {
          method: 'POST',
          body: { email: fd.get('email'), password: fd.get('password') },
        });
        closeModal('auth-modal');
        await refreshAuthUI();
      } catch (ex) {
        err.textContent = ex.message;
      }
    });
  }
  if (registerForm) {
    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = document.getElementById('register-error');
      err.textContent = '';
      const fd = new FormData(registerForm);
      try {
        await api('/api/auth/register', {
          method: 'POST',
          body: {
            name: fd.get('name'),
            email: fd.get('email'),
            password: fd.get('password'),
          },
        });
        closeModal('auth-modal');
        await refreshAuthUI();
      } catch (ex) {
        err.textContent = ex.message;
      }
    });
  }

  document.querySelectorAll('[data-logout]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api('/api/auth/logout', { method: 'POST', body: {} });
      await refreshAuthUI();
    });
  });
}

function setAuthTab(tab) {
  document.querySelectorAll('[data-auth-tab]').forEach((b) => {
    b.classList.toggle('active', b.getAttribute('data-auth-tab') === tab);
  });
  const login = document.getElementById('login-panel');
  const reg = document.getElementById('register-panel');
  if (login) login.hidden = tab !== 'login';
  if (reg) reg.hidden = tab !== 'register';
  const panel = tab === 'register' ? reg : login;
  const field = panel && panel.querySelector('input');
  if (field && document.getElementById('auth-modal')?.classList.contains('open')) field.focus();
}

function authModalHtml() {
  return `
  <div class="modal-backdrop" id="auth-modal" aria-hidden="true">
    <div class="modal" role="dialog" aria-modal="true" aria-labelledby="auth-title">
      <h2 id="auth-title">Account</h2>
      <p class="hint">Optional — you can also checkout as a guest.</p>
      <div class="tabs">
        <button type="button" class="active" data-auth-tab="login">Log in</button>
        <button type="button" data-auth-tab="register">Register</button>
      </div>
      <div id="login-panel">
        <form id="login-form">
          <div class="form-row"><label for="login-email">Email</label><input id="login-email" name="email" type="email" required autocomplete="email"></div>
          <div class="form-row"><label for="login-password">Password</label><input id="login-password" name="password" type="password" required autocomplete="current-password"></div>
          <p class="error" id="login-error"></p>
          <div class="modal-actions">
            <button type="button" class="btn secondary" data-close-auth>Cancel</button>
            <button type="submit" class="btn">Log in</button>
          </div>
        </form>
      </div>
      <div id="register-panel" hidden>
        <form id="register-form">
          <div class="form-row"><label for="register-name">Name</label><input id="register-name" name="name" type="text" autocomplete="name"></div>
          <div class="form-row"><label for="register-email">Email</label><input id="register-email" name="email" type="email" required autocomplete="email"></div>
          <div class="form-row"><label for="register-password">Password (min 8 characters)</label><input id="register-password" name="password" type="password" required minlength="8" autocomplete="new-password"></div>
          <p class="error" id="register-error"></p>
          <div class="modal-actions">
            <button type="button" class="btn secondary" data-close-auth>Cancel</button>
            <button type="submit" class="btn">Create account</button>
          </div>
        </form>
      </div>
    </div>
  </div>`;
}

function ensureAuthModal() {
  if (!document.getElementById('auth-modal')) {
    document.body.insertAdjacentHTML('beforeend', authModalHtml());
  }
  wireAuthModal();
}

document.addEventListener('DOMContentLoaded', async () => {
  ensureAuthModal();
  await Promise.all([refreshCartBadge(), refreshAuthUI()]);
});

window.TCGApp = { refreshCartBadge, refreshAuthUI, openModal, closeModal };
})();
