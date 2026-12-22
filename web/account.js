(function () {
  function $(id) { return document.getElementById(id); }
  function post(path, body, method) {
    return fetch(path, { method: method || 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Something went wrong.'); return j; }); });
  }
  function show(email) {
    $('in').hidden = !!email; $('out').hidden = !email;
    if (email) $('who').textContent = email;
  }
  fetch('/api/me').then(function (r) { return r.json(); }).then(function (m) { show(m.email); });
  $('login').addEventListener('submit', function (e) {
    e.preventDefault(); $('lerr').textContent = '';
    post('/api/login', { email: $('le').value, password: $('lp').value }).then(function (m) { show(m.email); }).catch(function (x) { $('lerr').textContent = x.message; });
  });
  $('reg').addEventListener('submit', function (e) {
    e.preventDefault(); $('rerr').textContent = '';
    post('/api/register', { email: $('re').value, password: $('rp').value }).then(function () { return post('/api/login', { email: $('re').value, password: $('rp').value }); }).then(function (m) { show(m.email); }).catch(function (x) { $('rerr').textContent = /Wrong email/.test(x.message) ? 'Could not sign you in. If you already have an account with this email, use Sign in above.' : x.message; });
  });
  $('logout').addEventListener('click', function () { post('/api/logout').then(function () { show(null); }); });
  $('del').addEventListener('submit', function (e) {
    e.preventDefault(); $('derr').textContent = '';
    if (!confirm('Delete your account and all your videos?')) return;
    post('/api/me', { password: $('delpw').value }, 'DELETE').then(function () { try { localStorage.removeItem('rr-jobs'); } catch (x) {} show(null); }).catch(function (x) { $('derr').textContent = x.message; });
  });
  ['style', 'music', 'voice'].forEach(function (k) {
    var el = $('d' + k); if (!el) return;
    try { el.value = localStorage.getItem('rr-default-' + k) || ''; } catch (x) {}
    el.addEventListener('change', function () { try { localStorage.setItem('rr-default-' + k, el.value); } catch (x) {} });
  });
})();
