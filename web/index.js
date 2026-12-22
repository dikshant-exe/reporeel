function accentValue() { var a = document.getElementById('accent'); return a && a.dataset.touched ? a.value : ''; }
(function () { var a = document.getElementById('accent'); if (a) a.addEventListener('input', function () { a.dataset.touched = '1'; }); })();
(function () {
  var form = document.getElementById('go'), input = document.getElementById('link'), err = document.getElementById('err'), btn = document.getElementById('btn');
  try { ['style', 'music', 'voice', 'format', 'resolution'].forEach(function (k) { var v = localStorage.getItem('rr-default-' + k); if (v && document.getElementById(k)) document.getElementById(k).value = v; }); } catch (x) {}
  form.addEventListener('submit', function (e) {
    e.preventDefault(); err.textContent = ''; btn.disabled = true; btn.textContent = 'Starting…';
    var file = document.getElementById('logo').files[0];
    if (file && file.size > 400000) { err.textContent = 'The logo must be under 400 KB.'; btn.disabled = false; btn.textContent = 'Make my video'; return; }
    var read = file ? new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { ok(String(r.result).split(',')[1] || ''); }; r.onerror = no; r.readAsDataURL(file); }) : Promise.resolve('');
    read.then(function (logo) { return fetch('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ logo: logo, link: input.value, style: document.getElementById('style').value, music: document.getElementById('music').value, voice: document.getElementById('voice').value, length: document.getElementById('length').value, accent: accentValue(), title: document.getElementById('title').value, cta: document.getElementById('cta').value, format: document.getElementById('format').value, resolution: document.getElementById('resolution').value }) }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (r) {
        if (!r.ok) throw new Error(r.j.error || 'Something went wrong.');
        window.RR.remember(r.j.id, r.j.link, r.j.deleteToken); location.href = '/job?id=' + encodeURIComponent(r.j.id);
      })
      .catch(function (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Make my video'; });
  });
})();
