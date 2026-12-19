import { spawn } from 'node:child_process';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Db, Job } from './db.ts';

export interface RunResult { ok: boolean; error: string }
/** Runs one job. The default spawns the real engine in its own process; tests can pass another. */
export type Runner = (job: Job, outDir: string, onStage: (stage: string, detail: string) => void) => Promise<RunResult>;

export const JOB_TIMEOUT_MS = 12 * 60_000;

/** The real engine, in a separate process: a crash or a frozen browser cannot take the web server down, and it can be killed. */
export const makeEngineRunner = (allowLocal: boolean): Runner => (job, outDir, onStage) => new Promise((resolve) => {
  const o = JSON.parse(job.options || '{}') as { style?: string; music?: string; voice?: string; format?: string; resolution?: string; length?: string; accent?: string; title?: string; cta?: string; logo?: string };
  const flags = [...(o.style ? ['--style', o.style] : []), ...(o.music === 'off' ? ['--silent'] : o.music ? ['--mood', o.music] : []), ...(o.voice ? ['--voice', o.voice] : []), ...(o.format ? ['--format', o.format] : []), ...(o.resolution ? ['--resolution', o.resolution] : []), ...(o.length ? ['--length', o.length] : []), ...(o.accent ? ['--accent', o.accent] : []), ...(o.title ? ['--title', o.title] : []), ...(o.cta ? ['--cta', o.cta] : []), ...(o.logo === 'png' || o.logo === 'jpg' ? ['--logo', join(outDir, `logo-input.${o.logo}`)] : [])];
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/cli.ts', 'reel', job.link, '--out', outDir, ...(allowLocal ? ['--allow-local'] : []), ...flags], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', GITHUB_TOKEN: process.env.GITHUB_TOKEN ?? '', PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH ?? '' }, // no other secrets reach the browser process
  });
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
  const timer = setTimeout(() => { failure = 'This took longer than 12 minutes, so it was stopped.'; child.kill('SIGKILL'); }, JOB_TIMEOUT_MS);
  child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: `Could not start the video engine: ${e.message}` }); });
  child.on('close', (code) => {
    clearTimeout(timer);
    resolve(code === 0 ? { ok: true, error: '' } : { ok: false, error: failure || 'The video engine stopped without saying why.' });
  });
});

/** Starts a job from a clean folder, but keeps the logo the person uploaded for it. */
export async function clearExceptLogo(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    if (!/^logo-input\.(png|jpg)$/.test(name)) await rm(join(dir, name), { recursive: true, force: true });
  }
}

export const engineRunner: Runner = makeEngineRunner(false);

export class Worker {
  private running = false;
  private loopDone: Promise<void> = Promise.resolve();
  private stopped = false;
  private wake: (() => void) | undefined;
  constructor(private db: Db, private dataDir: string, private runner: Runner = engineRunner) {}

  jobDir(id: string): string { return join(this.dataDir, 'jobs', id); }

  start(): void { this.loopDone = this.loop().catch(() => {}); }
  /** Stops taking jobs and waits (up to 5s) for the current database call to finish. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.wake?.();
    await Promise.race([this.loopDone, new Promise<void>((r) => setTimeout(r, 5000))]);
  }
  poke(): void { this.wake?.(); }

  private async loop(): Promise<void> {
    if (this.running) return;
    this.running = true;
    while (!this.stopped) {
      const job = this.db.claim();
      if (!job) {
        await new Promise<void>((r) => { this.wake = r; setTimeout(r, 2000); });
        continue;
      }
      const dir = this.jobDir(job.id);
      try {
        await clearExceptLogo(dir);
        const result = await this.runner(job, dir, (s, d) => this.db.stage(job.id, s, d));
        let story = '';
        try { story = await readFile(join(dir, 'story.txt'), 'utf8'); } catch { /* a failed job has none */ }
        if (result.ok) {
          try { await readFile(join(dir, 'reel.mp4')); } catch { throw new Error('The engine said it finished but no video exists.'); }
          this.db.finish(job.id, 'done', '', story);
        } else this.db.finish(job.id, 'failed', result.error, story);
      } catch (error) {
        this.db.finish(job.id, 'failed', (error as Error).message);
      }
    }
    this.running = false;
  }
}
