(function () {
  var list = document.getElementById('list');
  var mine = window.RR.mine();
  fetch('/api/my/jobs').then(function (r) { return r.ok ? r.json() : { jobs: [] }; }).then(function (m) {
    var known = {}; mine.forEach(function (x) { known[x.id] = 1; });
    (m.jobs || []).forEach(function (j) { if (!known[j.id]) mine.push({ id: j.id, link: j.link, at: j.created, token: '' }); });
    draw();
  }).catch(draw);
  function draw() {
  list.innerHTML = '';
  if (!mine.length) { list.innerHTML = '<li>You have not made a video in this browser yet. <a class="cta" href="/">Make one</a></li>'; return; }
  mine.forEach(function (m) {
    var li = document.createElement('li');
    li.innerHTML = '<span><strong class="l"></strong><br><small class="s">Checking…</small></span><span class="row"><a class="ghost open" href="/job?id=' + encodeURIComponent(m.id) + '">Open</a><button class="ghost del">Delete</button></span>';
    li.querySelector('.l').textContent = m.link;
    list.appendChild(li);
    fetch('/api/jobs/' + encodeURIComponent(m.id)).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (r) {
      li.querySelector('.s').textContent = r.ok ? ({ done: 'Ready', failed: 'Failed', queued: 'Waiting', running: 'Being made' }[r.j.status] || r.j.status) + ' · ' + new Date(m.at).toLocaleString() : 'Expired (videos are deleted after 24 hours)';
      if (!r.ok) li.querySelector('.open').remove();
    });
    li.querySelector('.del').onclick = function () {
      fetch('/api/jobs/' + encodeURIComponent(m.id), { method: 'DELETE', headers: { 'x-delete-token': m.token || '' } }).finally(function () { window.RR.forget(m.id); li.remove(); });
    };
  });
  }
})();
