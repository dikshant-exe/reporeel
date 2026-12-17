(function () {
  var form = document.getElementById('go'), input = document.getElementById('link'), err = document.getElementById('err'), btn = document.getElementById('btn');
  form.addEventListener('submit', function (e) {
    e.preventDefault(); err.textContent = ''; btn.disabled = true; btn.textContent = 'Starting…';
    fetch('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ link: input.value, style: document.getElementById('style').value, music: document.getElementById('music').value }) })
      .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (r) {
        if (!r.ok) throw new Error(r.j.error || 'Something went wrong.');
        window.RR.remember(r.j.id, r.j.link); location.href = '/job?id=' + encodeURIComponent(r.j.id);
      })
      .catch(function (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Make my video'; });
  });
})();
