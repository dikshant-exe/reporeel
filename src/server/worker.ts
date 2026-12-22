import { spawn } from 'node:child_process';
import { mkdir, lstat, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db, Job } from './db.ts';

export interface RunResult { ok: boolean; error: string }
/** Runs one job. The default spawns the real engine in its own process; tests can pass another. */
export interface RunControl {
  /** Aborted when the job must stop (account deleted, server shutting down). The runner must then end the engine and everything it started. */
  signal: AbortSignal;
  /** Called with the engine's process id as soon as it exists, so a restart can find and stop a leftover engine. */
  onSpawn: (pid: number) => void;
}
export type Runner = (job: Job, outDir: string, onStage: (stage: string, detail: string) => void, control?: RunControl) => Promise<RunResult>;

/** Stop timings. graceMs: how long an engine gets to stop politely before its whole process group is killed. waitMs: the longest anyone waits for it to be gone. (Mutable only so tests can use short times.) */
export const stopTimings = { graceMs: 5_000, waitMs: 20_000 };

const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const groupAlive = (pid: number): boolean => { try { process.kill(-pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Asks a process group to stop, then kills it. Resolves true once no process of the group is left. */
export async function stopGroup(pid: number, graceMs = stopTimings.graceMs, waitMs = stopTimings.waitMs): Promise<boolean> {
  const signal = (sig: NodeJS.Signals) => { try { process.kill(-pid, sig); } catch { /* already gone */ } };
  signal('SIGTERM');
  const start = Date.now();
  let killed = false;
  while (Date.now() - start < waitMs) {
    if (!groupAlive(pid)) return true;
    if (!killed && Date.now() - start >= graceMs) { signal('SIGKILL'); killed = true; }
    await sleep(50);
  }
  signal('SIGKILL');
  await sleep(100);
  return !groupAlive(pid);
}

export const JOB_TIMEOUT_MS = 12 * 60_000;

/** The real engine, in a separate process: a crash or a frozen browser cannot take the web server down, and it can be killed. */
export type EngineCommand = (job: Job, outDir: string) => { file: string; args: string[] };

export const makeEngineRunner = (allowLocal: boolean, command?: EngineCommand): Runner => (job, outDir, onStage, control) => new Promise((resolve) => {
  if (control?.signal.aborted) { resolve({ ok: false, error: 'Stopped before it started.' }); return; }
  const o = JSON.parse(job.options || '{}') as { style?: string; music?: string; voice?: string; format?: string; resolution?: string; length?: string; accent?: string; title?: string; cta?: string; logo?: string };
  const flags = [...(o.style ? ['--style', o.style] : []), ...(o.music === 'off' ? ['--silent'] : o.music ? ['--mood', o.music] : []), ...(o.voice ? ['--voice', o.voice] : []), ...(o.format ? ['--format', o.format] : []), ...(o.resolution ? ['--resolution', o.resolution] : []), ...(o.length ? ['--length', o.length] : []), ...(o.accent ? ['--accent', o.accent] : []), ...(o.title ? ['--title', o.title] : []), ...(o.cta ? ['--cta', o.cta] : []), ...(o.logo === 'png' || o.logo === 'jpg' ? ['--logo', join(outDir, `logo-input.${o.logo}`)] : [])];
  const spec = command ? command(job, outDir) : { file: process.execPath, args: ['--import', 'tsx', 'src/cli.ts', 'reel', job.link, '--out', outDir, ...(allowLocal ? ['--allow-local'] : []), ...flags] };
  // The engine is the only process that gets GITHUB_TOKEN (to read repositories). It starts Chromium, which gets a smaller environment
  // still (see src/browser.ts). Nothing else from the server's environment (METRICS_TOKEN, ...) is passed on.
  // detached: the engine leads its own process group, so Chromium and anything else it starts can be stopped together.
  const child = spawn(spec.file, spec.args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
    env: Object.fromEntries(Object.entries({ PATH: process.env.PATH, HOME: process.env.HOME, GITHUB_TOKEN: process.env.GITHUB_TOKEN, PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH, NODE_ENV: process.env.NODE_ENV, REPOREEL_UNSANDBOXED_DEV: process.env.REPOREEL_UNSANDBOXED_DEV, TZ: process.env.TZ, LANG: process.env.LANG, TMPDIR: process.env.TMPDIR }).filter(([, v]) => typeof v === 'string' && v !== '')) as Record<string, string>,
  });
  if (child.pid) control?.onSpawn(child.pid);
  let stopping = false;
  const onAbort = () => { stopping = true; if (child.pid) void stopGroup(child.pid); };
  control?.signal.addEventListener('abort', onAbort, { once: true });
  if (control?.signal.aborted) onAbort();
  let failure = '';
  const read = (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) {
      const stage = /^@@stage (\w+)\s?(.*)$/.exec(line);
      if (stage) onStage(stage[1]!, stage[2]!);
      const failed = /^FAILED: (.*)$/.exec(line);
      if (failed) failure = failed[1]!;
    }
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  const timer = setTimeout(() => { failure = 'This took longer than 12 minutes, so it was stopped.'; if (child.pid) void stopGroup(child.pid, 1000); }, JOB_TIMEOUT_MS);
  child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: `Could not start the video engine: ${e.message}` }); });
  child.on('close', (code) => {
    clearTimeout(timer);
    control?.signal.removeEventListener('abort', onAbort);
    // The engine itself has ended; make sure nothing it started (Chromium) outlives it.
    const finish = () => resolve(stopping ? { ok: false, error: 'Stopped.' } : code === 0 ? { ok: true, error: '' } : { ok: false, error: failure || 'The video engine stopped without saying why.' });
    if (child.pid && groupAlive(child.pid)) void stopGroup(child.pid, 500, 5000).then(finish); else finish();
  });
});

/** Starts a job from a clean folder, but keeps the logo the person uploaded for it. */
export async function clearExceptLogo(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!/^logo-input\.(png|jpg)$/.test(name)) await rm(join(dir, name), { recursive: true, force: true });
  }
}

export const engineRunner: Runner = makeEngineRunner(false);

interface Current { job: Job; controller: AbortController; done: Promise<void>; settle: () => void; reason: 'user' | 'shutdown' | undefined }

/** Names of job folders look like this. Anything else in the jobs folder is left alone. */
const JOB_FOLDER = /^[\w-]{10,30}$/;

export class Worker {
  private running = false;
  private loopDone: Promise<void> = Promise.resolve();
  private stopped = false;
  private wake: (() => void) | undefined;
  private current: Current | undefined;
  constructor(private db: Db, private dataDir: string, private runner: Runner = engineRunner) {}

  jobDir(id: string): string { return join(this.dataDir, 'jobs', id); }
  private pidFile(id: string): string { return join(this.dataDir, 'engines', `${id}.pid`); }
  /** The job being made right now, if any. */
  currentJobId(): string | undefined { return this.current?.job.id; }

  /**
   * Starts the loop. Before it takes any job it stops engines left behind by a crashed server, so a recovered job can
   * never run twice at the same time.
   */
  start(): void { this.loopDone = this.reapLeftovers().catch(() => {}).then(() => this.loop()).catch(() => {}); }

  /** Stops engines (and their browsers) that an earlier server process left running. Returns how many were stopped. */
  async reapLeftovers(): Promise<number> {
    let stopped = 0;
    for (const name of await readdir(join(this.dataDir, 'engines')).catch(() => [] as string[])) {
      const file = join(this.dataDir, 'engines', name);
      const pid = Number((await readFile(file, 'utf8').catch(() => '')).trim());
      if (Number.isInteger(pid) && pid > 1 && groupAlive(pid)) {
        // Only a process that really is one of ours (a stale file could name an unrelated, reused id).
        const cmd = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
        const ours = cmd === '' ? alive(pid) : cmd.includes(name.replace(/\.pid$/, '')) || cmd.includes('cli.ts');
        if (ours && (await stopGroup(pid, 1000, 10_000))) stopped++;
      }
      await rm(file, { force: true });
    }
    return stopped;
  }

  /**
   * Stops the job that belongs to this account, if it is the one running, and waits (bounded) until its engine and
   * browser are gone. Returns false if they could not be stopped in time; the caller must then keep the data.
   */
  async stopJobsOf(userId: string, waitMs = stopTimings.waitMs + 2000): Promise<boolean> {
    const cur = this.current;
    if (!cur || cur.job.user_id !== userId) return true;
    cur.reason = 'user';
    cur.controller.abort();
    const ended = await Promise.race([cur.done.then(() => true), sleep(waitMs).then(() => false)]);
    return ended;
  }

  /** Stops taking jobs, stops the engine that is running, and waits (bounded) until it is gone. Its job stays 'running' so recovery re-queues it. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    const cur = this.current;
    if (cur) { cur.reason ??= 'shutdown'; cur.controller.abort(); }
    await Promise.race([this.loopDone, sleep(stopTimings.waitMs + 2000)]);
  }
  poke(): void { this.wake?.(); }

  /**
   * Deletes job folders that no database row owns (left by a deleted account, a crash, or an interrupted upload).
   * A folder is kept if: it has a row, it is the job running now, its name is not a job name, it is not a plain directory, or it
   * changed within the grace period (an upload may be waiting for its row).
   */
  async sweepOrphans(graceMs = 3600_000, now = Date.now()): Promise<number> {
    const root = join(this.dataDir, 'jobs');
    let removed = 0;
    for (const name of await readdir(root).catch(() => [] as string[])) {
      if (!JOB_FOLDER.test(name)) continue;
      if (this.db.hasJob(name) || this.currentJobId() === name) continue;
      const path = join(root, name);
      const info = await lstat(path).catch(() => undefined);
      if (!info || now - info.mtimeMs < graceMs) continue;
      await rm(path, { recursive: true, force: true }); // rm on a symbolic link removes the link, never what it points to
      removed++;
    }
    return removed;
  }

  private async loop(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (!this.stopped) {
      const job = this.db.claim();
      if (!job) {
        await new Promise<void>((r) => { this.wake = r; setTimeout(r, 2000); });
        continue;
      }
      // Registered before any await, so an account deletion that arrives next can find and stop this job.
      let settle!: () => void;
      const done = new Promise<void>((r) => { settle = r; });
      const cur: Current = { job, controller: new AbortController(), done, settle, reason: undefined };
      this.current = cur;
      const dir = this.jobDir(job.id);
      try {
        if (this.stopped) cur.controller.abort();
        await clearExceptLogo(dir);
        if (cur.controller.signal.aborted) throw new Error('stopped');
        const result = await this.runner(job, dir, (s, d) => this.db.stage(job.id, s, d), {
          signal: cur.controller.signal,
          onSpawn: (pid) => { void mkdir(join(this.dataDir, 'engines'), { recursive: true }).then(() => writeFile(this.pidFile(job.id), String(pid))).catch(() => {}); },
        });
        if (cur.reason === 'user') continue; // the account is being deleted: write nothing, recreate nothing
        if (cur.reason === 'shutdown') continue; // left 'running' on purpose; recovery re-queues it at the next start
        let story = '';
        try { story = await readFile(join(dir, 'story.txt'), 'utf8'); } catch { /* a failed job has none */ }
        if (result.ok) {
          try { await readFile(join(dir, 'reel.mp4')); } catch { throw new Error('The engine said it finished but no video exists.'); }
          this.db.finish(job.id, 'done', '', story);
        } else this.db.finish(job.id, 'failed', result.error, story);
      } catch (error) {
        if (!cur.reason) this.db.finish(job.id, 'failed', (error as Error).message);
      } finally {
        await rm(this.pidFile(job.id), { force: true }).catch(() => {});
        this.current = undefined;
        cur.settle();
      }
    }
    this.running = false;
  }
}
