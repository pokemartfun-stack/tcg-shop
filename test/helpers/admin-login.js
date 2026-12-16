'use strict';
// Admin sign-in for tests. The session token is only ever sent in the HttpOnly `admin` cookie
// (never in the JSON reply), so tests read it from Set-Cookie and then use it as a Bearer token.
function adminTokenFrom(headers) {
  const raw = (headers && headers.get && headers.get('set-cookie')) || '';
  const m = raw.match(/(?:^|[\s,;])admin=([0-9a-f]{16,})/);
  return m ? m[1] : null;
}

async function adminLogin(base, password, extraHeaders = {}) {
  const res = await fetch(base + '/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...extraHeaders },
    body: JSON.stringify({ password }),
  });
  return adminTokenFrom(res.headers);
}

module.exports = { adminLogin, adminTokenFrom };
