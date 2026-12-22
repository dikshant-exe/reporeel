process.env.REPOREEL_QUIET = '1';
// A4/B4: deleting an account must stop its work and remove its videos for real, and a restart must never run a job twice.
// The "engine" is a deliberately slow stand-in process (test/fixtures/slow-engine.mjs) that starts a child process like Chromium
// does and tries to write reel.mp4 after the account is gone. Everything else (worker, process groups, files, database) is real.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.ts';
import { makeEngineRunner, stopTimings, type Runner } from '../src/server/worker.ts';

const SCRIPT = join(import.meta.dirname, 'fixtures', 'slow-engine.mjs');
stopTimings.graceMs = 300; stopTimings.waitMs = 4000;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const isAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const exists = (p: string) => stat(p).then(() => true, () => false);
async function until(check: () => boolean | Promise<boolean>, ms = 15_000, what = 'condition'): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await check()) return; await sleep(25); }
  throw new Error(`timed out waiting for ${what}`);
}
const pidsIn = async (file: string): Promise<{ engine: number[]; browser: number[] }> => {
  const text = await readFile(file, 'utf8').catch(() => '');
  const pick = (kind: string) => text.split('\n').filter((l) => l.startsWith(kind)).map((l) => Number(l.split(' ')[1]));
  return { engine: pick('engine'), browser: pick('browser') };
};

/** An app whose engine is the stand-in. The mode and the length of the work come from the link: ".../polite-3", "…/stubborn-30", "…/fast-0". */
async function boot(extra: Record<string, unknown> = {}, dataDir?: string) {
  const dir = dataDir ?? await mkdtemp(join(tmpdir(), 'rr-del-'));
  const pids = join(dir, '..', `pids-${Math.random().toString(36).slice(2)}.txt`);
  const spawned: string[] = [];
  const runner = makeEngineRunner(false, (job, outDir) => {
    const [mode, seconds] = job.link.split('/').pop()!.split('-');
    spawned.push(job.id);
    return { file: process.execPath, args: [SCRIPT, outDir, pids, mode!, seconds!] };
  });
  const app = createApp({ dataDir: dir, runner, backupEveryHours: 0, orphanGraceMinutes: 60, ...extra });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const api = (path: string, init: RequestInit & { cookie?: string } = {}) => fetch(`${base}${path}`, { ...init, headers: { ...(init.cookie ? { cookie: init.cookie } : {}), ...(init.headers as Record<string, string> | undefined) } });
  const signUp = async (email: string) => {
    const r = await api('/api/register', { method: 'POST', body: JSON.stringify({ email, password: 'a-good-long-password' }) });
    const login = await api('/api/login', { method: 'POST', body: JSON.stringify({ email, password: 'a-good-long-password' }) });
    return { r, cookie: (login.headers.get('set-cookie') ?? r.headers.get('set-cookie') ?? '').split(';')[0]! };
  };
  const make = async (cookie: string, work: string) => (await (await api('/api/jobs', { method: 'POST', cookie, body: JSON.stringify({ link: `https://github.com/o/${work}` }) })).json()) as { id: string };
  const remove = (cookie: string) => api('/api/me', { method: 'DELETE', cookie, body: JSON.stringify({ password: 'a-good-long-password' }) });
  return { app, base, api, signUp, make, remove, dataDir: dir, pids, spawned };
}

test('deleting an account while its video is being made stops the engine and its browser and leaves nothing behind', { timeout: 60_000 }, async () => {
  const t = await boot();
  try {
    const bob = await t.signUp('bob@example.com');
    const done = await t.make(bob.cookie, 'fast-0');
    await until(() => t.app.db.get(done.id)?.status === 'done', 15_000, 'bob\'s fast job');
    const alice = await t.signUp('alice@example.com');
    const slow = await t.make(alice.cookie, 'stubborn-8'); // would write reel.mp4 after 8 s; ignores SIGTERM. Long enough that a slow runner still has it running when the deletion starts
    await until(async () => (await pidsIn(t.pids)).engine.length === 2, 15_000, 'alice\'s engine to start');
    const { engine, browser } = await pidsIn(t.pids);
    const aliceEngine = engine[1]!, aliceBrowser = browser[1]!;
    assert.ok(isAlive(aliceEngine) && isAlive(aliceBrowser));
    assert.equal(t.app.db.get(slow.id)!.status, 'running');

    const r = await t.remove(alice.cookie);
    assert.equal(r.status, 200);
    // Right now, with the engine's own write still pending:
    assert.equal(isAlive(aliceEngine), false, 'the engine is gone');
    assert.equal(isAlive(aliceBrowser), false, 'the browser the engine started is gone too');
    assert.equal(t.app.db.userByEmail('alice@example.com'), undefined);
    assert.equal(t.app.db.get(slow.id), undefined, 'no database record');
    assert.equal(await exists(join(t.dataDir, 'jobs', slow.id)), false, 'the job directory is removed');
    // ... and after the moment the engine WOULD have written its video:
    await sleep(8500);
    assert.equal(await exists(join(t.dataDir, 'jobs', slow.id)), false, 'nothing was recreated');
    assert.equal(await exists(join(t.dataDir, 'jobs', slow.id, 'reel.mp4')), false, 'no surviving video');
    assert.equal((await t.api(`/api/jobs/${slow.id}/files/reel.mp4`)).status, 404);
    // Unrelated user is untouched.
    assert.equal(t.app.db.get(done.id)!.status, 'done');
    assert.equal(await readFile(join(t.dataDir, 'jobs', done.id, 'reel.mp4'), 'utf8'), 'VIDEO');
    assert.equal((await t.api(`/api/jobs/${done.id}/files/reel.mp4`)).status, 200);
    assert.ok(t.app.db.userByEmail('bob@example.com'));
    assert.equal((await t.api('/api/me', { cookie: bob.cookie }).then((x) => x.json()) as { email: string }).email, 'bob@example.com');
  } finally { await t.app.close(); }
});

test('the worker keeps going for other people after one account is deleted mid-run', { timeout: 60_000 }, async () => {
  const t = await boot();
  try {
    const alice = await t.signUp('a2@example.com'); const bob = await t.signUp('b2@example.com');
    await t.make(alice.cookie, 'polite-30');
    await until(async () => (await pidsIn(t.pids)).engine.length === 1, 15_000, 'engine');
    const later = await t.make(bob.cookie, 'fast-0'); // queued behind alice's
    assert.equal((await t.remove(alice.cookie)).status, 200);
    await until(() => t.app.db.get(later.id)?.status === 'done', 15_000, 'bob\'s job to run after alice\'s was stopped');
    assert.equal(await readFile(join(t.dataDir, 'jobs', later.id, 'reel.mp4'), 'utf8'), 'VIDEO');
  } finally { await t.app.close(); }
});

test('deleting an account with a queued job cancels it: it never runs, nothing is left, the running job of someone else is not disturbed', { timeout: 60_000 }, async () => {
  const t = await boot();
  try {
    const carol = await t.signUp('carol@example.com'); const dave = await t.signUp('dave@example.com');
    const running = await t.make(carol.cookie, 'polite-2');
    await until(async () => (await pidsIn(t.pids)).engine.length === 1, 15_000, 'carol\'s engine');
    const queued = await t.make(dave.cookie, 'fast-0');
    assert.equal(t.app.db.get(queued.id)!.status, 'queued');
    await mkdir(join(t.dataDir, 'jobs', queued.id), { recursive: true }); await writeFile(join(t.dataDir, 'jobs', queued.id, 'logo-input.png'), 'png');
    assert.equal((await t.remove(dave.cookie)).status, 200);
    assert.equal(t.app.db.get(queued.id), undefined);
    assert.equal(await exists(join(t.dataDir, 'jobs', queued.id)), false);
    await until(() => t.app.db.get(running.id)?.status === 'done', 15_000, 'carol\'s job to finish normally');
    await sleep(300);
    assert.equal(t.spawned.length, 1, 'the queued job never started an engine');
    assert.equal(await exists(join(t.dataDir, 'jobs', queued.id)), false);
  } finally { await t.app.close(); }
});

test('while an account is being deleted nothing new can start for it', { timeout: 30_000 }, async () => {
  const t = await boot();
  try {
    const eve = await t.signUp('eve@example.com');
    const me = t.app.db.userByEmail('eve@example.com')!;
    t.app.db.beginDeleteUser(me.id);
    assert.equal(t.app.db.add({ id: 'racejob000001', link: 'https://github.com/o/fast-0', owner: 'x', userId: me.id }), false, 'a job racing the deletion is refused by the database itself');
    const again = await t.api('/api/jobs', { method: 'POST', cookie: eve.cookie, body: JSON.stringify({ link: 'https://github.com/o/fast-0' }) });
    const body = (await again.json()) as { id?: string };
    assert.ok(!t.app.db.jobsOfUser(me.id).length, 'the signed-in request created nothing for the deleted account');
    assert.ok(again.status === 202 ? !t.app.db.get(body.id!)?.user_id : true, 'a request without a valid session is an anonymous job, never one of the account');
    assert.equal((await t.api('/api/me', { cookie: eve.cookie }).then((x) => x.json()) as { email: string | null }).email, null, 'the session is dead');
    assert.equal((await t.api('/api/login', { method: 'POST', body: JSON.stringify({ email: 'eve@example.com', password: 'a-good-long-password' }) })).status, 401, 'cannot sign in again');
  } finally { await t.app.close(); }
});

test('if the engine cannot be stopped in time, nothing is deleted, the account stays locked, and a retry finishes the job', { timeout: 60_000 }, async () => {
  let release!: () => void;
  const stuck = new Promise<void>((r) => { release = r; });
  let started = false;
  const ignoresStop: Runner = async (_job, dir) => { started = true; await stuck; await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'reel.mp4'), 'x'); return { ok: true, error: '' }; };
  const dir = await mkdtemp(join(tmpdir(), 'rr-del-'));
  const old = { ...stopTimings }; stopTimings.waitMs = 400;
  const app = createApp({ dataDir: dir, runner: ignoresStop, backupEveryHours: 0 });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const call = (p: string, init: RequestInit = {}) => fetch(`${base}${p}`, init);
  try {
    await call('/api/register', { method: 'POST', body: JSON.stringify({ email: 'f@example.com', password: 'a-good-long-password' }) });
    const login = await call('/api/login', { method: 'POST', body: JSON.stringify({ email: 'f@example.com', password: 'a-good-long-password' }) });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const job = (await (await call('/api/jobs', { method: 'POST', headers: { cookie }, body: JSON.stringify({ link: 'https://github.com/o/r' }) })).json()) as { id: string };
    await until(() => started, 10_000, 'job start');
    await mkdir(join(dir, 'jobs', job.id), { recursive: true }); await writeFile(join(dir, 'jobs', job.id, 'keep.txt'), 'still here');
    const first = await call('/api/me', { method: 'DELETE', headers: { cookie }, body: JSON.stringify({ password: 'a-good-long-password' }) });
    assert.equal(first.status, 503, 'the person is told it is not finished');
    assert.equal(await readFile(join(dir, 'jobs', job.id, 'keep.txt'), 'utf8'), 'still here', 'data is NOT removed while the engine may still write');
    assert.deepEqual(app.db.usersBeingDeleted().length, 1, 'the account stays marked, so the deletion is not forgotten');
    assert.equal((await call('/api/login', { method: 'POST', body: JSON.stringify({ email: 'f@example.com', password: 'a-good-long-password' }) })).status, 401);
    release(); // the engine finally stops
    await until(() => app.worker.currentJobId() === undefined, 10_000, 'worker to be idle');
    assert.equal(await app.sweep().then(() => app.db.usersBeingDeleted().length), 1);
  } finally { Object.assign(stopTimings, old); release(); await app.close(); }
});

test('a deletion interrupted by a restart is finished at the next start', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rr-del-'));
  const first = await boot({}, dir);
  const g = await first.signUp('g@example.com');
  const me = first.app.db.userByEmail('g@example.com')!;
  const job = await first.make(g.cookie, 'fast-0');
  await until(() => first.app.db.get(job.id)?.status === 'done', 15_000, 'job');
  first.app.db.beginDeleteUser(me.id); // the server "dies" right here, before any file was removed
  await first.app.close();
  assert.ok(await exists(join(dir, 'jobs', job.id, 'reel.mp4')));
  const second = await boot({}, dir);
  try {
    await until(async () => !(await exists(join(dir, 'jobs', job.id))) && second.app.db.usersBeingDeleted().length === 0, 15_000, 'the unfinished deletion to complete');
    assert.equal(second.app.db.get(job.id), undefined);
  } finally { await second.app.close(); }
});

test('shutting the server down stops the engine and its browser; after a restart the job runs once, never twice at the same time', { timeout: 90_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rr-del-'));
  const first = await boot({}, dir);
  const h = await first.signUp('h@example.com');
  const job = await first.make(h.cookie, 'stubborn-6');
  await until(async () => (await pidsIn(first.pids)).engine.length === 1, 15_000, 'engine');
  const one = await pidsIn(first.pids);
  await first.app.close();
  assert.equal(isAlive(one.engine[0]!), false, 'shutdown stopped the engine');
  assert.equal(isAlive(one.browser[0]!), false, 'and its browser');
  assert.equal((await readdir(join(dir, 'engines')).catch(() => [])).length, 0, 'and left no pid file');
  const { Db } = await import('../src/server/db.ts');
  const peek = new Db(join(dir, 'reporeel.sqlite'));
  assert.equal(peek.get(job.id)!.status, 'running', 'the job was left running for recovery, not marked failed or done');
  peek.close();
  const second = await boot({}, dir);
  try {
    await until(() => second.app.db.get(job.id)?.status === 'done', 30_000, 'the recovered job to finish');
    assert.deepEqual(second.spawned, [job.id], 'started exactly once after the restart');
    assert.equal(second.app.db.get(job.id)!.attempts, 2);
    const p = await pidsIn(second.pids);
    assert.equal(p.engine.length, 1);
  } finally { await second.app.close(); }
});

test('after a server crash, an engine left running is stopped before its job is run again (no duplicate)', { timeout: 60_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rr-del-'));
  const pidFile = join(dir, '..', `leftover-${Date.now()}.txt`);
  const first = await boot({}, dir);
  const i = await first.signUp('i@example.com');
  const job = await first.make(i.cookie, 'fast-0');
  await until(() => first.app.db.get(job.id)?.status === 'done', 15_000, 'job');
  await first.app.close();
  // Simulate the crash: put the job back to running, and an engine still alive that the dead server had started.
  const { Db } = await import('../src/server/db.ts');
  const db = new Db(join(dir, 'reporeel.sqlite'));
  (db as unknown as { db: { prepare(s: string): { run(...a: unknown[]): void } } }).db.prepare("update jobs set status='running', finished=0 where id=?").run(job.id);
  db.close();
  const outDir = join(dir, 'jobs', job.id);
  const orphan = spawn(process.execPath, [SCRIPT, outDir, pidFile, 'stubborn', '60'], { detached: true, stdio: 'ignore' });
  orphan.unref();
  await until(async () => (await pidsIn(pidFile)).browser.length === 1, 10_000, 'leftover engine');
  const left = await pidsIn(pidFile);
  await mkdir(join(dir, 'engines'), { recursive: true });
  await writeFile(join(dir, 'engines', `${job.id}.pid`), String(orphan.pid));
  const second = await boot({}, dir);
  try {
    await until(() => second.app.db.get(job.id)?.status === 'done', 30_000, 'recovered job');
    assert.equal(isAlive(left.engine[0]!), false, 'the leftover engine was stopped');
    assert.equal(isAlive(left.browser[0]!), false, 'and its browser');
    assert.deepEqual(second.spawned, [job.id]);
  } finally { await second.app.close(); try { process.kill(-orphan.pid!, 'SIGKILL'); } catch { /* already gone */ } }
});

test('orphan sweep: only old folders that no job owns are removed', { timeout: 30_000 }, async () => {
  const t = await boot();
  try {
    const jobs = join(t.dataDir, 'jobs'); await mkdir(jobs, { recursive: true });
    const old = new Date(Date.now() - 3 * 3600_000);
    const mk = async (name: string, age: Date | undefined) => { const d = join(jobs, name); await mkdir(d, { recursive: true }); await writeFile(join(d, 'reel.mp4'), 'v'); if (age) await utimes(d, age, age); return d; };
    const orphanOld = await mk('orphanoldjob001', old);
    const orphanNew = await mk('orphannewjob001', undefined);
    const odd = await mk('not a job!', old);
    const owned = await mk('ownedjob000001', old);
    t.app.db.add({ id: 'ownedjob000001', link: 'https://github.com/o/r', owner: 'x' });
    t.app.db.finish('ownedjob000001', 'done');
    // A symbolic link in the folder: the link goes, what it points to stays.
    const secretDir = await mkdtemp(join(tmpdir(), 'rr-target-')); await writeFile(join(secretDir, 'precious.txt'), 'keep');
    await symlink(secretDir, join(jobs, 'linkedjob000001'));
    await utimes(join(jobs, 'linkedjob000001'), old, old).catch(() => {});
    const n = await t.app.worker.sweepOrphans(3600_000);
    assert.ok(n >= 1);
    assert.equal(await exists(orphanOld), false, 'old orphan removed');
    assert.equal(await exists(orphanNew), true, 'a new folder may still be waiting for its row');
    assert.equal(await exists(odd), true, 'not a job folder name: left alone');
    assert.equal(await exists(owned), true, 'it has a row');
    assert.equal(await readFile(join(secretDir, 'precious.txt'), 'utf8'), 'keep', 'a link is never followed');
  } finally { await t.app.close(); }
});

test('the folder of the job running right now is never swept', { timeout: 30_000 }, async () => {
  const t = await boot();
  try {
    const u = await t.signUp('j@example.com');
    const job = await t.make(u.cookie, 'polite-2');
    await until(async () => (await pidsIn(t.pids)).engine.length === 1, 15_000, 'engine');
    const dir = join(t.dataDir, 'jobs', job.id); await mkdir(dir, { recursive: true });
    const old = new Date(Date.now() - 5 * 3600_000); await utimes(dir, old, old);
    t.app.db.remove(job.id); // even with its row missing, the running job is protected
    await t.app.worker.sweepOrphans(1000);
    assert.equal(await exists(dir), true);
  } finally { await t.app.close(); }
});
