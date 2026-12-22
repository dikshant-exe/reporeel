// A1: a repository must never be able to make RepoReel read or show files outside the repository.
// Every secret below is a planted fake. No real credentials or databases are used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertPlainTree, readInside, resolveInside } from '../src/fsguard.ts';
import { serve } from '../src/serve.ts';
import { resolveTarget, type Cloner } from '../src/repo.ts';

const SECRET = 'FAKE-SECRET-token=ghp_PLANTED0123456789';
const DB = 'SQLite format 3\0FAKE-DATABASE-ROW password-hash=scrypt$planted';

/** A temporary world: an outside area holding planted secrets, and a repository folder inside it. */
async function world() {
  const base = await mkdtemp(join(tmpdir(), 'rr-sym-'));
  const outside = join(base, 'outside');
  const repo = join(base, 'repo');
  await mkdir(outside); await mkdir(join(outside, 'other-dir')); await mkdir(repo); await mkdir(join(repo, 'assets')); await mkdir(join(repo, 'sub', 'deep'), { recursive: true });
  await writeFile(join(outside, 'secret.txt'), SECRET);
  await writeFile(join(outside, 'fake.sqlite'), DB);
  await writeFile(join(outside, 'other-dir', 'x.txt'), SECRET);
  await writeFile(join(repo, 'index.html'), '<!doctype html><title>Legit</title><h1>Hello legit</h1>');
  await writeFile(join(repo, 'assets', 'app.js'), 'console.log("legit asset")');
  await writeFile(join(repo, 'sub', 'page.html'), '<p>sub page</p>');
  return { base, outside, repo, plant: async () => {
    await symlink(join(outside, 'secret.txt'), join(repo, 'leak.txt'));            // 1. link to a secret file
    await symlink(join(outside, 'fake.sqlite'), join(repo, 'db.sqlite'));          // 2. link to a database file
    await symlink(join(outside, 'other-dir'), join(repo, 'linked-dir'));           // 3. link to a directory
    await symlink(join(outside, 'secret.txt'), join(repo, 'sub', 'deep', 'n.txt')); // 4. nested link
  } };
}

const raw = (port: number, path: string): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
  const req = request({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => { let body = ''; res.on('data', (c) => (body += c)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body })); });
  req.on('error', reject); req.end();
});

test('the scan refuses each kind of link, before anything is served', async () => {
  for (const [label, make] of [
    ['file link', async (w: Awaited<ReturnType<typeof world>>) => symlink(join(w.outside, 'secret.txt'), join(w.repo, 'leak.txt'))],
    ['database link', async (w: Awaited<ReturnType<typeof world>>) => symlink(join(w.outside, 'fake.sqlite'), join(w.repo, 'db.sqlite'))],
    ['directory link', async (w: Awaited<ReturnType<typeof world>>) => symlink(join(w.outside, 'other-dir'), join(w.repo, 'linked-dir'))],
    ['nested link', async (w: Awaited<ReturnType<typeof world>>) => symlink(join(w.outside, 'secret.txt'), join(w.repo, 'sub', 'deep', 'n.txt'))],
    ['dangling link', async (w: Awaited<ReturnType<typeof world>>) => symlink('/nonexistent/place', join(w.repo, 'gone.txt'))],
  ] as const) {
    const w = await world();
    await assert.doesNotReject(assertPlainTree(w.repo), `${label}: a clean tree must pass`);
    await make(w);
    await assert.rejects(assertPlainTree(w.repo), /symbolic link/, label);
  }
});

test('the scan also enforces size and count limits and refuses special files', async () => {
  const w = await world();
  await assert.rejects(assertPlainTree(w.repo, { totalBytes: 10, files: 100, fileBytes: 1000, depth: 10 }), /larger than/);
  await assert.rejects(assertPlainTree(w.repo, { totalBytes: 1e9, files: 2, fileBytes: 1000, depth: 10 }), /more than 2 files/);
  await assert.rejects(assertPlainTree(w.repo, { totalBytes: 1e9, files: 100, fileBytes: 20, depth: 10 }), /larger than/);
  await assert.rejects(assertPlainTree(w.repo, { totalBytes: 1e9, files: 100, fileBytes: 1000, depth: 1 }), /nested too deeply/);
  execFileSync('mkfifo', [join(w.repo, 'pipe')]);
  await assert.rejects(assertPlainTree(w.repo), /special file/);
});

test('the file server is safe on its own: links are never followed, legitimate files still work', async () => {
  const w = await world();
  await w.plant(); // the scan is deliberately NOT run: the server must hold up by itself
  const s = await serve(w.repo);
  const port = Number(new URL(s.url).port);
  try {
    for (const p of ['/leak.txt', '/db.sqlite', '/linked-dir/x.txt', '/sub/deep/n.txt', '/linked-dir/', '/linked-dir']) {
      const r = await raw(port, p);
      assert.equal(r.status, 404, p);
      assert.ok(!r.body.includes('PLANTED') && !r.body.includes('FAKE-'), `secret leaked through ${p}`);
    }
    const ok = await raw(port, '/index.html');
    assert.equal(ok.status, 200); assert.match(ok.body, /Hello legit/);
    assert.match((await raw(port, '/')).body, /Hello legit/);
    assert.match((await raw(port, '/assets/app.js')).body, /legit asset/);
    assert.match((await raw(port, '/sub/page.html')).body, /sub page/);
    assert.equal((await raw(port, '/assets/app.js?x=1#y')).status, 200);
  } finally { s.server.close(); }
});

test('traversal, odd encodings, null bytes, backslashes and absolute paths are all refused', async () => {
  const w = await world();
  await writeFile(join(w.base, 'parent-secret.txt'), SECRET);
  await mkdir(join(w.base, 'repo-evil')); await writeFile(join(w.base, 'repo-evil', 'index.html'), SECRET); // a sibling that shares the folder name's prefix
  const s = await serve(w.repo);
  const port = Number(new URL(s.url).port);
  const bad = ['/../parent-secret.txt', '/../outside/secret.txt', '/%2e%2e/parent-secret.txt', '/%2E%2E/%2E%2E/etc/passwd', '/..%2fparent-secret.txt', '/%2e%2e%2fparent-secret.txt',
    '/assets/../../parent-secret.txt', '/..%5cparent-secret.txt', '/assets%5c..%5c..%5cparent-secret.txt', '/%252e%252e/parent-secret.txt', '/%25%32%65%25%32%65/x', '/index.html%00.png', '/assets/app.js%00',
    '//etc/passwd', '/etc/passwd', '/./../parent-secret.txt', '/..;/parent-secret.txt', '/../repo-evil/index.html', '/%c0%ae%c0%ae/parent-secret.txt', '/%', '/%zz', '/assets//app.js'];
  try {
    for (const p of bad) {
      const r = await raw(port, p);
      assert.ok(r.status === 404 || r.status === 400, `${p} gave ${r.status}`);
      assert.ok(!r.body.includes('PLANTED') && !r.body.includes('root:'), `leak through ${p}`);
    }
    // Direct calls too, including inputs an HTTP client would never send.
    for (const p of ['relative/path', '', '/a/../../b', '/x\0y']) assert.equal(await resolveInside(w.repo, p), undefined, JSON.stringify(p));
    assert.equal(await readInside(w.repo, '/../parent-secret.txt'), undefined);
    assert.ok(await readInside(w.repo, '/index.html'));
  } finally { s.server.close(); }
});

test('a real git clone of a repository with links materialises them, and the scan rejects it before it is served', async () => {
  const w = await world();
  const origin = join(w.base, 'origin'); await mkdir(origin);
  await cp(w.repo, origin, { recursive: true });
  await symlink(join(w.outside, 'secret.txt'), join(origin, 'leak.txt'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { cwd: origin, stdio: 'pipe' });
  git('init', '-q'); git('add', '-A'); git('commit', '-q', '-m', 'evil');
  const cloner: Cloner = async (_o, _n, dir) => { execFileSync('git', ['-c', 'protocol.file.allow=always', 'clone', '--depth', '1', '--quiet', `file://${origin}`, dir], { stdio: 'pipe' }); };
  const facts = { repo: { owner: 'evil', name: 'repo' }, description: '', homepage: '', hasPages: false, topics: [] } as never;
  const fetcher = (async () => new Response('', { status: 404 })) as typeof fetch;
  const work = join(w.base, 'work');
  await assert.rejects(resolveTarget(facts, work, fetcher, cloner), /symbolic link \(leak\.txt\)/);
  assert.equal(existsSync(join(work, 'repo')), false, 'the unsafe clone is deleted');
  // The same repository without the link is accepted and served from the folder that holds index.html.
  const clean = join(w.base, 'work2');
  const good: Cloner = async (_o, _n, dir) => { await cp(w.repo, dir, { recursive: true }); };
  const t = await resolveTarget(facts, clean, fetcher, good);
  assert.ok(t.serveDir && (await readdir(t.serveDir)).includes('index.html'));
  assert.equal((await readdir(join(clean, 'repo'))).includes('.git'), false);
});

test('the pipeline on a malicious fixture: the planted secret is not served and does not appear in the video', { timeout: 300_000 }, async () => {
  const tesseract = (() => { try { execFileSync('tesseract', ['--version'], { stdio: 'pipe' }); return true; } catch { return false; } })();
  assert.ok(tesseract, 'tesseract (OCR) must be installed to check video frames: apt-get install tesseract-ocr');
  const CANARY = 'LEAK CANARY Q7X2Z9'; // short words, so a large heading wraps and stays readable to the OCR
  const demo = new URL('../examples/tasks/index.html', import.meta.url).pathname;
  const page = (await readFile(demo, 'utf8')) + `<script>fetch('/leak.txt').then(r=>r.ok?r.text():'(not found)').then(t=>{var d=document.createElement('div');d.textContent=t.trim().slice(0,40);d.style.cssText='position:fixed;top:45%;left:0;right:0;z-index:99999;pointer-events:none;background:#fff;color:#000;font:900 56px sans-serif;padding:12px';document.body.appendChild(d)})</script>`;
  assert.ok(page.includes('/leak.txt'), 'the fixture page really asks for the linked file');
  const secrets = await mkdtemp(join(tmpdir(), 'rr-outside-'));
  await writeFile(join(secrets, 'secret.txt'), CANARY);
  const build = async (kind: 'attack' | 'control') => {
    const dir = await mkdtemp(join(tmpdir(), `rr-fixture-${kind}-`));
    await writeFile(join(dir, 'index.html'), page);
    if (kind === 'attack') await symlink(join(secrets, 'secret.txt'), join(dir, 'leak.txt'));
    else await writeFile(join(dir, 'leak.txt'), CANARY); // control: the same text as a plain file, which MAY be served
    return dir;
  };
  const filmAndRead = async (dir: string) => {
    const s = await serve(dir);
    const out = await mkdtemp(join(tmpdir(), 'rr-out-'));
    try {
      // Asynchronous on purpose: this process must keep answering the engine's requests to the fixture server.
      await promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'reel', s.url, '--allow-local', '--silent', '--out', out], { cwd: new URL('..', import.meta.url).pathname, timeout: 240_000, env: { ...process.env } });
    } finally { s.server.close(); }
    let text = '';
    for (const t of [3.5, 5, 6.5, 8.5, 10, 11.5, 13.5, 15, 16.5]) {
      const png = join(out, `f${t}.png`);
      try { execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(t), '-i', join(out, 'reel.mp4'), '-frames:v', '1', png], { stdio: 'pipe' }); } catch { continue; }
      text += execFileSync('tesseract', [png, '-', '--psm', '11'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().toUpperCase();
    }
    return text;
  };
  const control = await filmAndRead(await build('control'));
  assert.ok(control.includes('CANARY'), `the control run must show the canary, otherwise this test cannot detect a leak. OCR saw: ${control.replace(/\s+/g, ' ').slice(0, 400)}`);
  const attack = await filmAndRead(await build('attack'));
  assert.ok(!attack.includes('CANARY') && !attack.includes('Q7X2Z9'), 'the planted secret reached the rendered video');
});
