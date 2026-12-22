process.env.REPOREEL_QUIET = '1';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.ts';
import { hashPassword, verifyPassword, checkEmail, checkPassword } from '../src/server/auth.ts';
import { Limiter } from '../src/server/limits.ts';
import { Db } from '../src/server/db.ts';
import type { Runner } from '../src/server/worker.ts';

const engine: Runner = async (_job, dir) => {
  await mkdir(dir, { recursive: true });
  for (const f of ['reel.mp4', 'thumbnail.png', 'caption.txt', 'storyboard.json']) await writeFile(join(dir, f), 'x');
  return { ok: true, error: '' };
};

async function boot(extra: Record<string, unknown> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'rr-sec-'));
  const app = createApp({ dataDir, runner: engine, backupEveryHours: 0, ...extra });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const api = (path: string, init: RequestInit & { cookie?: string } = {}) =>
    fetch(`${base}${path}`, { ...init, headers: { ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.headers as Record<string, string> | undefined) } });
  const signUp = async (email: string, password = 'a-good-long-password') => {
    // Registering signs nobody in (see the enumeration test); signing in is the second step, as the website does it.
    const r = await api('/api/register', { method: 'POST', body: JSON.stringify({ email, password }) });
    const login = await api('/api/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    return { r, login, cookie };
  };
  return { app, base, api, signUp, dataDir };
}

test('passwords are stored only as salted scrypt hashes, and checked correctly', async () => {
  const h1 = await hashPassword('correct horse battery');
  const h2 = await hashPassword('correct horse battery');
  assert.match(h1, /^scrypt\$32768\$8\$1\$/);
  assert.notEqual(h1, h2, 'each hash has its own salt');
  assert.ok(!h1.includes('correct horse'));
  assert.equal(await verifyPassword('correct horse battery', h1), true);
  assert.equal(await verifyPassword('correct horse batterz', h1), false);
  assert.equal(await verifyPassword('x', 'garbage'), false);
});

test('email and password rules', () => {
  assert.equal(checkEmail(' Me@Example.com '), 'me@example.com');
  for (const bad of ['', 'a', 'a@b', 'a b@c.com', '<x>@c.com', "a'--@c.com", 42, 'x'.repeat(300) + '@a.com']) assert.equal(checkEmail(bad), undefined, String(bad));
  assert.match(checkPassword('short')!, /at least 10/);
  assert.match(checkPassword('aaaaaaaaaaaa')!, /too easy/);
  assert.match(checkPassword('password123456')!, /too easy/);
  assert.equal(checkPassword('a-good-long-password'), undefined);
});

test('sign up, session cookie flags, me, sign out, and the stored data', async () => {
  const { app, api, signUp, dataDir } = await boot();
  try {
    const { r, login, cookie } = await signUp('Dev@Example.com');
    assert.equal(r.status, 201);
    assert.equal(r.headers.get('set-cookie'), null, 'registering does not sign anyone in');
    const setCookie = login.headers.get('set-cookie')!;
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.deepEqual(await (await api('/api/me', { cookie })).json(), { email: 'dev@example.com', created: ((await (await api('/api/me', { cookie })).json()) as { created: number }).created });
    assert.deepEqual(await (await api('/api/me')).json(), { email: null });
    const u = app.db.userByEmail('dev@example.com')!;
    assert.ok(u.hash.startsWith('scrypt$') && !u.hash.includes('a-good-long-password'));
    const token = cookie.split('=')[1]!;
    assert.equal(app.db.sessionUser(token), undefined, 'the database holds only a hash of the session token, not the token');
    await api('/api/logout', { method: 'POST', cookie });
    assert.deepEqual(await (await api('/api/me', { cookie })).json(), { email: null }, 'the old cookie no longer works');
    assert.ok(dataDir);
  } finally { await app.close(); }
});

test('login: wrong password and unknown email look the same, and attempts are limited', async () => {
  const { app, api, signUp } = await boot();
  try {
    await signUp('a@example.com');
    const wrong = await api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'a@example.com', password: 'nope-nope-nope' }) });
    const nobody = await api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'nobody@example.com', password: 'nope-nope-nope' }) });
    assert.equal(wrong.status, 401);
    assert.equal(nobody.status, 401);
    assert.deepEqual(await wrong.json(), await nobody.json());
    const good = await api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'a@example.com', password: 'a-good-long-password' }) });
    assert.equal(good.status, 200);
    let last = 0;
    for (let i = 0; i < 12; i++) last = (await api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'a@example.com', password: 'bad-bad-bad-bad' }) })).status;
    assert.equal(last, 429);
  } finally { await app.close(); }
});

test('SQL injection strings are just text', async () => {
  const { app, api, signUp } = await boot();
  try {
    const evil = ["'; drop table jobs; --", "' or '1'='1", '1; delete from users'];
    for (const e of evil) {
      assert.equal((await api('/api/login', { method: 'POST', body: JSON.stringify({ email: e, password: e }) })).status, 401);
      assert.equal((await api(`/api/jobs/${encodeURIComponent(e)}`)).status, 404);
      assert.equal((await api('/api/jobs', { method: 'POST', body: JSON.stringify({ link: e }) })).status, 400);
    }
    const { r } = await signUp('ok@example.com');
    assert.equal(r.status, 201);
    assert.equal(app.db.stats().users, 1, 'tables are intact');
    assert.equal(app.db.waiting(), 0);
  } finally { await app.close(); }
});

test('a request that claims to come from another website is refused (CSRF), and no CORS header is ever sent', async () => {
  const { app, api, base } = await boot();
  try {
    const r = await api('/api/jobs', { method: 'POST', headers: { origin: 'https://evil.example' }, body: JSON.stringify({ link: 'https://github.com/o/r' }) });
    assert.equal(r.status, 403);
    assert.equal(app.db.waiting(), 0);
    const same = await api('/api/jobs', { method: 'POST', headers: { origin: base }, body: JSON.stringify({ link: 'https://github.com/o/r' }) });
    assert.equal(same.status, 202);
    for (const path of ['/', '/api/health', '/api/me']) assert.equal((await api(path, { headers: { origin: 'https://evil.example' } })).headers.get('access-control-allow-origin'), null, path);
    const pre = await api('/api/jobs', { method: 'OPTIONS', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    assert.ok([403, 405].includes(pre.status), 'a CORS preflight is never approved');
    assert.equal(pre.headers.get('access-control-allow-origin'), null);
  } finally { await app.close(); }
});

test('IDOR: one person cannot delete or list another person\'s videos', async () => {
  const { app, api, signUp } = await boot();
  try {
    const a = await signUp('a@example.com');
    const b = await signUp('b@example.com');
    const made = (await (await api('/api/jobs', { method: 'POST', cookie: a.cookie, body: JSON.stringify({ link: 'https://github.com/o/r' }) })).json()) as { id: string; deleteToken: string };
    for (let i = 0; i < 100 && app.db.get(made.id)!.status !== 'done'; i++) await new Promise((r) => setTimeout(r, 30));
    assert.equal((await api(`/api/jobs/${made.id}`, { method: 'DELETE', cookie: b.cookie })).status, 403);
    assert.equal((await api(`/api/jobs/${made.id}`, { method: 'DELETE' })).status, 403);
    const listA = (await (await api('/api/my/jobs', { cookie: a.cookie })).json()) as { jobs: { id: string }[] };
    const listB = (await (await api('/api/my/jobs', { cookie: b.cookie })).json()) as { jobs: { id: string }[] };
    assert.deepEqual(listA.jobs.map((j) => j.id), [made.id]);
    assert.deepEqual(listB.jobs, []);
    assert.equal((await api('/api/my/jobs')).status, 401);
    assert.equal((await api(`/api/jobs/${made.id}`, { method: 'DELETE', cookie: a.cookie })).status, 200, 'the owner can');
  } finally { await app.close(); }
});

test('deleting an account removes the user, its sessions, its videos and their files', async () => {
  const { app, api, signUp, dataDir } = await boot();
  try {
    const a = await signUp('gone@example.com');
    const made = (await (await api('/api/jobs', { method: 'POST', cookie: a.cookie, body: JSON.stringify({ link: 'https://github.com/o/r' }) })).json()) as { id: string };
    for (let i = 0; i < 100 && app.db.get(made.id)!.status !== 'done'; i++) await new Promise((r) => setTimeout(r, 30));
    await stat(join(dataDir, 'jobs', made.id, 'reel.mp4'));
    assert.equal((await api('/api/me', { method: 'DELETE', cookie: a.cookie, body: JSON.stringify({ password: 'wrong-wrong-wrong' }) })).status, 403);
    assert.equal((await api('/api/me', { method: 'DELETE', cookie: a.cookie, body: JSON.stringify({ password: 'a-good-long-password' }) })).status, 200);
    assert.equal(app.db.userByEmail('gone@example.com'), undefined);
    assert.equal(app.db.get(made.id), undefined);
    await assert.rejects(stat(join(dataDir, 'jobs', made.id)));
    assert.deepEqual(await (await api('/api/me', { cookie: a.cookie })).json(), { email: null });
  } finally { await app.close(); }
});

test('signed-in people get a higher hourly quota than anonymous visitors', async () => {
  const { app, api, signUp } = await boot({ perHour: 1, perHourSignedIn: 3 });
  try {
    const post = (cookie?: string) => api('/api/jobs', { method: 'POST', cookie, body: JSON.stringify({ link: 'https://github.com/o/r' }) });
    assert.equal((await post()).status, 202);
    assert.equal((await post()).status, 429);
    const { cookie } = await signUp('q@example.com');
    for (let i = 0; i < 3; i++) assert.equal((await post(cookie)).status, 202);
    assert.equal((await post(cookie)).status, 429);
  } finally { await app.close(); }
});

test('metrics are off without the secret, and report real numbers with it', async () => {
  const off = await boot();
  try { assert.equal((await off.api('/api/metrics')).status, 404); } finally { await off.app.close(); }
  const { app, api } = await boot({ metricsToken: 'secret-token-123' });
  try {
    assert.equal((await api('/api/metrics')).status, 404);
    assert.equal((await api('/api/metrics', { headers: { authorization: 'Bearer wrong' } })).status, 404);
    await api('/api/jobs', { method: 'POST', body: JSON.stringify({ link: 'https://github.com/o/r' }) });
    const m = (await (await api('/api/metrics', { headers: { authorization: 'Bearer secret-token-123' } })).json()) as Record<string, number>;
    assert.equal(m.jobsCreated, 1);
    assert.equal(m.schema, 4);
    assert.ok(m.requests >= 3);
  } finally { await app.close(); }
});

test('too many requests from one visitor are slowed down', async () => {
  const { app, api } = await boot({ perMinute: 5 });
  try {
    const codes: number[] = [];
    for (let i = 0; i < 8; i++) codes.push((await api('/api/health')).status);
    assert.deepEqual(codes, [200, 200, 200, 200, 200, 429, 429, 429]);
  } finally { await app.close(); }
});

test('pages are cached with an ETag and answer 304 when unchanged', async () => {
  const { app, api } = await boot();
  try {
    const first = await api('/');
    const etag = first.headers.get('etag')!;
    assert.ok(etag);
    assert.equal((await api('/', { headers: { 'if-none-match': etag } })).status, 304);
  } finally { await app.close(); }
});

test('the database upgrades an older file step by step, and a backup is a working copy', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'rr-mig-'));
  const { DatabaseSync } = await import('node:sqlite');
  const old = new DatabaseSync(join(dataDir, 'old.sqlite'));
  old.exec(`create table jobs (id text primary key, link text not null, status text not null, stage text not null default '', detail text not null default '', error text not null default '', owner text not null, created integer not null, started integer not null default 0, finished integer not null default 0, attempts integer not null default 0, story text not null default '');
    insert into jobs (id, link, status, owner, created) values ('keepme', 'https://github.com/o/r', 'done', 'x', 1);`);
  old.close();
  const db = new Db(join(dataDir, 'old.sqlite'));
  assert.equal(db.version(), 4);
  assert.equal(db.get('keepme')!.link, 'https://github.com/o/r', 'old data survives the upgrade');
  assert.equal(db.get('keepme')!.user_id, '');
  db.backup(join(dataDir, 'copy.sqlite'));
  db.close();
  const copy = new Db(join(dataDir, 'copy.sqlite'));
  assert.equal(copy.get('keepme')!.status, 'done');
  copy.close();
  const reopened = new Db(join(dataDir, 'old.sqlite'));
  assert.equal(reopened.version(), 4, 'opening twice does not run steps twice');
  reopened.close();
});

test('the limiter forgets old attempts', () => {
  const l = new Limiter(2, 1000);
  assert.ok(l.take('k', 0)); assert.ok(l.take('k', 10)); assert.ok(!l.take('k', 20));
  assert.ok(l.take('k', 1500));
});

test('hostile text from a page or error message cannot run script in the job page', { timeout: 60_000 }, async () => {
  const { chromium } = await import('playwright');
  const { app, base } = await boot();
  const browser = await chromium.launch();
  try {
    app.db.add({ id: 'xssjob0000001', link: 'https://github.com/o/r', owner: 'x' });
    app.db.finish('xssjob0000001', 'done', '', '<img src=x onerror="window.__pwned=1">\n<script>window.__pwned=2</script>');
    app.db.add({ id: 'xssjob0000002', link: 'https://github.com/o/r', owner: 'x' });
    app.db.finish('xssjob0000002', 'failed', '<img src=x onerror="window.__pwned=3">');
    const page = await (await browser.newContext()).newPage();
    const csp: string[] = [];
    page.on('console', (m) => csp.push(m.text()));
    for (const id of ['xssjob0000001', 'xssjob0000002']) {
      await page.goto(`${base}/job?id=${id}`);
      await page.waitForTimeout(600);
      assert.equal(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned), undefined, `script ran on ${id}`);
      assert.equal(await page.locator('.box img, .box script').count(), 0, 'the text was shown as text, not as markup');
    }
    assert.match(await page.content(), /&lt;img|onerror/);
  } finally { await browser.close(); await app.close(); }
});

test('narration and silent cannot be combined, and unknown voices are refused', async () => {
  const { app, api } = await boot();
  try {
    const post = (b: object) => api('/api/jobs', { method: 'POST', body: JSON.stringify({ link: 'https://github.com/o/r', ...b }) });
    assert.equal((await post({ voice: 'robot; rm -rf /' })).status, 400);
    assert.equal((await post({ voice: 'us-male', music: 'off' })).status, 400);
    assert.equal((await post({ voice: 'us-male' })).status, 202);
  } finally { await app.close(); }
});

test('registering does not reveal whether an email already has an account (same status, same body, no cookie, same work)', async () => {
  const { app, api } = await boot();
  try {
    const reg = (email: string, password = 'a-good-long-password') => api('/api/register', { method: 'POST', body: JSON.stringify({ email, password }) });
    const fresh = await reg('new@example.com');
    const again = await reg('new@example.com', 'a-different-long-password');
    assert.equal(fresh.status, 201);
    assert.equal(again.status, fresh.status);
    assert.deepEqual(await again.json(), await fresh.json());
    assert.equal(fresh.headers.get('set-cookie'), null);
    assert.equal(again.headers.get('set-cookie'), null);
    // The second registration did not change the password of the existing account, and did not let the caller in.
    assert.equal((await api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'new@example.com', password: 'a-different-long-password' }) })).status, 401);
    assert.equal((await api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'new@example.com', password: 'a-good-long-password' }) })).status, 200);
    // Bad input is still reported as bad input (it says nothing about other accounts).
    assert.equal((await reg('nonsense')).status, 400);
    assert.equal((await reg('x@example.com', 'short')).status, 400);
  } finally { await app.close(); }
});

test('an Origin of "null", an unparseable one, or another site is refused on purpose (403), never a server error', async () => {
  const { app, base } = await boot();
  try {
    for (const origin of ['null', 'not a url', 'https://evil.example', 'file://', 'chrome-extension://abc']) {
      const r = await fetch(`${base}/api/login`, { method: 'POST', headers: { origin }, body: JSON.stringify({ email: 'a@example.com', password: 'x' }) });
      assert.equal(r.status, 403, `Origin ${JSON.stringify(origin)}`);
      assert.match(((await r.json()) as { error: string }).error, /another website/);
    }
    const same = await fetch(`${base}/api/login`, { method: 'POST', headers: { origin: base }, body: JSON.stringify({ email: 'a@example.com', password: 'x' }) });
    assert.equal(same.status, 401, 'the site\'s own origin still works');
    const none = await fetch(`${base}/api/login`, { method: 'POST', body: JSON.stringify({ email: 'a@example.com', password: 'x' }) });
    assert.equal(none.status, 401, 'no Origin header (a script or curl) is not a browser cross-site request');
  } finally { await app.close(); }
});

test('logs hold no passwords, emails, session tokens, links or delete codes after sign-up, job, and account deletion', async () => {
  const lines: string[] = [];
  const orig = console.log; console.log = (...a: unknown[]) => { lines.push(a.join(' ')); };
  delete process.env.REPOREEL_QUIET;
  const { app, api } = await boot();
  try {
    const email = 'logleak@example.com', password = 'zebra-Quartz-77-secret';
    await api('/api/register', { method: 'POST', body: JSON.stringify({ email, password }) });
    const login = await api('/api/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    const job = (await (await api('/api/jobs', { method: 'POST', cookie, body: JSON.stringify({ link: 'https://github.com/owner-secretname/repo-secretname' }) })).json()) as { id: string; deleteToken: string };
    await api('/api/login', { method: 'POST', body: JSON.stringify({ email, password: 'wrong-wrong-wrong' }) });
    await api('/api/me', { method: 'DELETE', cookie, body: JSON.stringify({ password }) });
    const all = lines.join('\n');
    assert.ok(all.length > 0, 'something was logged');
    for (const secret of [password, email, cookie.split('=')[1]!, 'secretname', job.deleteToken]) assert.ok(!all.includes(secret), `log contains ${secret.slice(0, 6)}…`);
  } finally { console.log = orig; process.env.REPOREEL_QUIET = '1'; await app.close(); }
});
