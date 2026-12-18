/* Shared page chrome and helpers. Loaded as a normal script from every page. */
(function () {
  var nav = [['/', 'Make a video'], ['/history', 'My videos'], ['/docs', 'Docs'], ['/account', 'Account']];
  var head = document.getElementById('top');
  if (head) head.innerHTML = '<a class="logo" href="/">Repo<b>Reel</b></a><nav aria-label="Main">' + nav.map(function (n) { return '<a href="' + n[0] + '">' + n[1] + '</a>'; }).join('') + '</nav>';
  var foot = document.getElementById('foot');
  if (foot) foot.innerHTML = '<a href="/terms">Terms</a><a href="/privacy">Privacy</a><a href="/docs">Docs</a><a href="https://github.com/dikshant-exe/reporeel">Source on GitHub</a><p>RepoReel records the real site and never invents features. Videos are deleted after 24 hours.</p>';
  window.RR = {
    mine: function () { try { return JSON.parse(localStorage.getItem('rr-jobs') || '[]'); } catch (e) { return []; } },
    remember: function (id, link, token) {
      try { var l = window.RR.mine().filter(function (j) { return j.id !== id; }); l.unshift({ id: id, link: link, at: Date.now(), token: token || '' }); localStorage.setItem('rr-jobs', JSON.stringify(l.slice(0, 50))); } catch (e) { /* private mode: history just will not be kept */ }
    },
    forget: function (id) { try { localStorage.setItem('rr-jobs', JSON.stringify(window.RR.mine().filter(function (j) { return j.id !== id; }))); } catch (e) {} },
    text: function (s) { var d = document.createElement('div'); d.textContent = s; return d.innerHTML; }
  };
})();
