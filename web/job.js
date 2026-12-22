(function () {
  var id = new URLSearchParams(location.search).get('id') || '';
  var root = document.getElementById('job');
  var STAGES = [['checking', 'Checking the link', 'Making sure it is a public site'], ['reading', 'Reading the project', 'Description, topics and README from GitHub'], ['finding', 'Finding where it runs', 'Website field, GitHub Pages, or files in the repo'],
    ['exploring', 'Exploring the app', 'Trying safe buttons, tabs and text boxes in a sealed browser'], ['planning', 'Choosing the best moments', 'Writing the storyboard'], ['filming', 'Filming and editing', 'Recording the real site, adding music, checking the result']];
  var timer;
  function esc(s) { return window.RR.text(String(s)); }
  function render(j) {
    if (j.status === 'failed') {
      root.className = 'job'; root.innerHTML = '<div class="box fail"><h2>This video could not be made</h2><p>' + esc(j.error) + '</p><div class="row"><a class="cta" href="/">Try another link</a></div></div>';
      return true;
    }
    if (j.status === 'done') {
      root.className = 'job ready';
      var base = '/api/jobs/' + j.id + '/files/';
      root.innerHTML = '<div><video controls playsinline preload="metadata" poster="' + base + 'thumbnail.png" src="' + base + 'reel.mp4"></video></div>' +
        '<div><h2>Your video is ready</h2><div class="row"><a class="cta" href="' + base + 'reel.mp4" download="reel.mp4">Download MP4</a><a class="ghost" href="' + base + 'thumbnail.png" download>Thumbnail</a><a class="ghost" href="' + base + 'storyboard.json" download>Storyboard</a><a class="ghost" href="' + base + 'caption.txt" download>Caption</a><a class="ghost" href="' + base + 'captions.srt" download>Subtitles (SRT)</a><a class="ghost" href="' + base + 'captions.vtt" download>Subtitles (VTT)</a><a class="ghost" id="narr" href="' + base + 'narration.wav" download hidden>Narration (WAV)</a></div>' +
        '<h3>Suggested post text</h3><div class="box" id="cap">Loading…</div><div class="row"><button class="ghost" id="copy">Copy text</button></div>' +
        '<h3>What RepoReel found and did</h3><div class="box">' + j.story.map(esc).join('\n') + '</div><p class="hint">Files are deleted 24 hours after creation. Download what you need.</p></div>';
      fetch(base + 'narration.wav', { method: 'HEAD' }).then(function (r) { if (r.ok) document.getElementById('narr').hidden = false; });
      fetch(base + 'caption.txt').then(function (r) { return r.text(); }).then(function (t) { document.getElementById('cap').textContent = t; document.getElementById('copy').onclick = function () { navigator.clipboard.writeText(t); this.textContent = 'Copied'; }; });
      return true;
    }
    var at = STAGES.findIndex(function (s) { return s[0] === j.stage; });
    var queued = j.status === 'queued';
    root.className = 'job';
    root.innerHTML = '<div><h2>' + (queued ? 'Waiting in line' : 'Making your video') + '</h2><p class="hint">' + esc(j.link) + '</p>' +
      (queued ? '<p>' + (j.position > 1 ? j.position - 1 + ' video(s) ahead of yours.' : 'You are next.') + '</p>' : '') +
      '<ol class="stages" aria-live="polite">' + STAGES.map(function (s, i) {
        var cls = queued ? '' : i < at ? 'done' : i === at ? 'on' : '';
        return '<li class="' + cls + '"><i></i><span>' + s[1] + '<small>' + (i === at && j.detail ? esc(j.detail) : s[2]) + '</small></span></li>';
      }).join('') + '</ol><p class="hint">This usually takes 2 to 5 minutes. You can leave this page open; it updates by itself.</p></div>';
    return false;
  }
  function poll() {
    fetch('/api/jobs/' + encodeURIComponent(id)).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); }).then(function (r) {
      if (!r.ok) { root.innerHTML = '<div class="box fail"><h2>Not found</h2><p>' + esc(r.j.error) + '</p><a class="cta" href="/">Make a new video</a></div>'; return; }
      if (!render(r.j)) timer = setTimeout(poll, 1500);
    }).catch(function () { timer = setTimeout(poll, 4000); });
  }
  if (!id) { root.innerHTML = '<div class="box"><p>No video was named in this address.</p><a class="cta" href="/">Make a video</a></div>'; } else poll();
})();
