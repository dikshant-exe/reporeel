process.env.REPOREEL_QUIET = '1';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.ts';
import type { Runner } from '../src/server/worker.ts';

// The stand-in engine below exists only in these tests, to exercise the queue, API and files. It makes no real video.
const VIDEO = Buffer.from('0123456789'.repeat(100));
const fakeEngine: Runner = async (job, dir, onStage) => {
  onStage('exploring', 'x');
  if (job.link.includes('fail')) return { ok: false, error: 'No usable moments found.' };
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'reel.mp4'), VIDEO);
  await writeFile(join(dir, 'thumbnail.png'), 'png');
  await writeFile(join(dir, 'caption.txt'), 'hello');
  await writeFile(join(dir, 'storyboard.json'), '{}');
  await writeFile(join(dir, 'secret.txt'), 'not for download');
  await writeFile(join(dir, 'story.txt'), 'Repo: a/b\nLive site: x');
  return { ok: true, error: '' };
};

async function boot(extra: Partial<Parameters<typeof createApp>[0]> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rr-data-'));
  const app = createApp({ dataDir, runner: fakeEngine, ...extra });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const post = (link: unknown) => fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link }) });
  const until = async (id: string, want: string) => {
    for (let i = 0; i < 100; i++) {
      const j = (await (await fetch(`${base}/api/jobs/${id}`)).json()) as { status: string };
      if (j.status === want) return j as Record<string, unknown>;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`never reached ${want}`);
  };
  return { app, base, post, until, dataDir };
}

test('a job goes from queued to done and its files can be fetched, with ranges', async () => {
  const { app, base, post, until } = await boot();
  try {
    const res = await post('https://github.com/owner/repo');
    assert.equal(res.status, 202);
    const { id } = (await res.json()) as { id: string };
    const done = await until(id, 'done');
    assert.deepEqual(done.story, ['Repo: a/b', 'Live site: x']);
    const video = await fetch(`${base}/api/jobs/${id}/files/reel.mp4`);
    assert.equal(video.headers.get('content-type'), 'video/mp4');
    assert.equal((await video.arrayBuffer()).byteLength, VIDEO.length);
    const part = await fetch(`${base}/api/jobs/${id}/files/reel.mp4`, { headers: { range: 'bytes=10-19' } });
    assert.equal(part.status, 206);
    assert.equal(await part.text(), '0123456789');
    assert.equal((await fetch(`${base}/api/jobs/${id}/files/secret.txt`)).status, 404, 'only listed files are served');
    assert.equal((await fetch(`${base}/api/jobs/${id}/files/..%2Freporeel.sqlite`)).status, 404);
  } finally { await app.close(); }
});

test('a failed job shows the plain-English reason', async () => {
  const { app, post, until } = await boot();
  try {
    const { id } = (await (await post('https://github.com/owner/fail')).json()) as { id: string };
    const j = await until(id, 'failed');
    assert.equal(j.error, 'No usable moments found.');
    assert.deepEqual(j.files, []);
  } finally { await app.close(); }
});

test('links to private networks and nonsense are refused before any job exists', async () => {
  const { app, post, base } = await boot();
  try {
    for (const bad of ['http://127.0.0.1:8080/', 'http://169.254.169.254/', 'file:///etc/passwd', 'javascript:alert(1)', '', 'x'.repeat(400), 42]) {
      const r = await post(bad);
      assert.equal(r.status, 400, String(bad));
    }
    assert.equal((await fetch(`${base}/api/jobs`, { method: 'POST', body: 'not json' })).status, 400);
    assert.equal((await fetch(`${base}/api/jobs`, { method: 'POST', body: 'x'.repeat(10_000) }).catch(() => ({ status: 413 }))).status !== 202, true);
    assert.equal(app.db.waiting(), 0);
  } finally { await app.close(); }
});

test('rate limit and queue cap', async () => {
  const a = await boot({ perHour: 2 });
  try {
    assert.equal((await a.post('https://github.com/o/r1')).status, 202);
    assert.equal((await a.post('https://github.com/o/r2')).status, 202);
    const third = await a.post('https://github.com/o/r3');
    assert.equal(third.status, 429);
    assert.match(((await third.json()) as { error: string }).error, /2 videos an hour/);
  } finally { await a.app.close(); }
  const b = await boot({ maxWaiting: 0 });
  try { assert.equal((await b.post('https://github.com/o/r')).status, 503); } finally { await b.app.close(); }
});

test('unknown job ids, bad methods and unknown pages are handled', async () => {
  const { app, base } = await boot();
  try {
    assert.equal((await fetch(`${base}/api/jobs/doesnotexist123456`)).status, 404);
    assert.equal((await fetch(`${base}/nope`)).status, 404);
    assert.match(await (await fetch(`${base}/nope`)).text(), /Page not found/);
    assert.equal((await fetch(`${base}/`, { method: 'PUT' })).status, 405);
    assert.equal((await fetch(`${base}/..%2f..%2fetc%2fpasswd`)).status, 404);
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
    assert.match(home.headers.get('content-security-policy') ?? '', /script-src 'self'/);
    for (const p of ['/job', '/history', '/docs', '/terms', '/privacy', '/robots.txt', '/app.css', '/chrome.js']) assert.equal((await fetch(`${base}${p}`)).status, 200, p);
  } finally { await app.close(); }
});

test('delete removes the files, and the sweep removes old jobs', async () => {
  const { app, base, post, until, dataDir } = await boot({ retentionHours: 0 });
  try {
    const { id, deleteToken } = (await (await post('https://github.com/o/r')).json()) as { id: string; deleteToken: string };
    await until(id, 'done');
    await stat(join(dataDir, 'jobs', id, 'reel.mp4'));
    assert.equal((await fetch(`${base}/api/jobs/${id}`, { method: 'DELETE' })).status, 403, 'deleting needs the delete token');
    assert.equal((await fetch(`${base}/api/jobs/${id}`, { method: 'DELETE', headers: { 'x-delete-token': 'wrong' } })).status, 403);
    assert.equal((await fetch(`${base}/api/jobs/${id}`, { method: 'DELETE', headers: { 'x-delete-token': deleteToken } })).status, 200);
    await assert.rejects(stat(join(dataDir, 'jobs', id)));
    assert.equal((await fetch(`${base}/api/jobs/${id}`)).status, 404);
    const second = (await (await post('https://github.com/o/r2')).json()) as { id: string };
    await until(second.id, 'done');
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(await app.sweep(), 1);
    assert.equal((await fetch(`${base}/api/jobs/${second.id}`)).status, 404);
  } finally { await app.close(); }
});

test('a job left running by a crash is put back in the line once, then failed', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rr-data-'));
  const { Db } = await import('../src/server/db.ts');
  const db = new Db(join(dataDir, 'reporeel.sqlite'));
  db.add({ id: 'crashedjob0001', link: 'https://github.com/o/r', owner: 'x' });
  db.claim();
  assert.equal(db.recover(2), 1);
  assert.equal(db.get('crashedjob0001')!.status, 'queued');
  db.claim();
  db.recover(2);
  assert.equal(db.get('crashedjob0001')!.status, 'failed');
  db.close();
});

test('look and music choices are checked and stored with the job', async () => {
  const { app, base, db } = await (async () => { const b = await boot(); return { ...b, db: b.app.db }; })();
  try {
    const bad = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link: 'https://github.com/o/r', style: 'neon' }) });
    assert.equal(bad.status, 400);
    const bad2 = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link: 'https://github.com/o/r', music: 'loud' }) });
    assert.equal(bad2.status, 400);
    const ok = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link: 'https://github.com/o/r', style: 'clean', music: 'off' }) });
    assert.equal(ok.status, 202);
    const { id } = (await ok.json()) as { id: string };
    assert.deepEqual(JSON.parse(db.get(id)!.options), { style: 'clean', music: 'off' });
  } finally { await app.close(); }
});

test('format and resolution are validated before a job is made', async () => {
  const { app, base } = await boot();
  try {
    for (const bad of [{ format: 'tall' }, { resolution: '4k' }]) {
      const r = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link: 'https://github.com/a/b', ...bad }) });
      assert.equal(r.status, 400);
    }
    const ok = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link: 'https://github.com/a/b', format: 'square', resolution: '720' }) });
    assert.equal(ok.status, 202);
  } finally { await app.close(); }
});

test('with a public address set, the site has a sitemap, canonical links and structured data', async () => {
  const { app, base } = await boot({ publicUrl: 'https://reel.example' });
  try {
    const map = await (await fetch(`${base}/sitemap.xml`)).text();
    assert.match(map, /<loc>https:\/\/reel\.example<\/loc>/);
    assert.match(await (await fetch(`${base}/robots.txt`)).text(), /Sitemap: https:\/\/reel\.example\/sitemap\.xml/);
    const home = await (await fetch(`${base}/`)).text();
    assert.match(home, /<link rel="canonical" href="https:\/\/reel\.example">/);
    assert.match(home, /application\/ld\+json/);
    assert.match(await (await fetch(`${base}/docs`)).text(), /canonical" href="https:\/\/reel\.example\/docs"/);
  } finally { await app.close(); }
});

test('without a public address there is no sitemap', async () => {
  const { app, base } = await boot();
  try { assert.equal((await fetch(`${base}/sitemap.xml`)).status, 404); } finally { await app.close(); }
});

test('a logo upload is checked by its bytes, kept with the job, and handed to the engine', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEUlEQVR4nGP4z8Dwn4GBgQEAFAAC/5Zy3QAAAABJRU5ErkJggg==';
  let seen = '';
  const { app, base, until } = await boot({ runner: async (job, outDir) => { seen = String(JSON.parse(job.options).logo) + ':' + (await stat(join(outDir, 'logo-input.png'))).size; await writeFile(join(outDir, 'reel.mp4'), VIDEO); return { ok: true, error: '' }; } });
  const post = (logo: string) => fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link: 'https://github.com/a/b', logo }) });
  try {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>').toString('base64');
    assert.equal((await post(svg)).status, 400, 'svg is refused');
    assert.equal((await post('not base64!!')).status, 400);
    assert.equal((await post('A'.repeat(600_001))).status, 400, 'too big');
    const ok = await post(png);
    assert.equal(ok.status, 202);
    await until(((await ok.json()) as { id: string }).id, 'done');
    assert.match(seen, /^png:\d+$/);
  } finally { await app.close(); }
});

test('starting a job again (after a restart) clears old results but keeps the uploaded logo', async () => {
  const { clearExceptLogo } = await import('../src/server/worker.ts');
  const dir = await mkdtemp(join(tmpdir(), 'rr-clear-'));
  for (const f of ['logo-input.png', 'reel.mp4', 'captions.srt', 'logo-upload', 'logo-input.png.evil']) await writeFile(join(dir, f), 'x');
  await mkdir(join(dir, 'work'));
  await clearExceptLogo(dir);
  assert.deepEqual((await readdir(dir)).sort(), ['logo-input.png']);
  await clearExceptLogo(join(dir, 'does-not-exist'));
});
