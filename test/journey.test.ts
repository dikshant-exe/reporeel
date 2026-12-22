// The whole product, no stand-ins: a job is submitted over HTTP, the real worker starts the real engine in its own
// process, which opens a real browser on a local test site and renders a real video, and the files are downloaded.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createApp } from '../src/server/app.ts';
import { serve } from '../src/serve.ts';

process.env.REPOREEL_QUIET = '1';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEUlEQVR4nGP4z8Dwn4GBgQEAFAAC/5Zy3QAAAABJRU5ErkJggg==', 'base64');

test('website to worker to engine to downloadable video, with options and a logo', { timeout: 280_000 }, async () => {
  const site = await serve(new URL('../examples/tasks', import.meta.url).pathname);
  const app = createApp({ dataDir: await mkdtemp(join(tmpdir(), 'rr-journey-')), allowLocalLinks: true, perHour: 20 });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  try {
    const made = await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link: site.url, format: 'square', resolution: '720', style: 'minimal', music: 'calm', voice: 'us-male', length: 'short', accent: '#10b981', title: 'Journey Test', cta: 'Try Journey', logo: PNG.toString('base64') }) });
    assert.equal(made.status, 202);
    const { id } = (await made.json()) as { id: string };
    let job: { status: string; error: string; files: string[]; stage: string };
    const seen = new Set<string>();
    for (let i = 0; i < 260; i++) {
      job = (await (await fetch(`${base}/api/jobs/${id}`)).json()) as typeof job;
      seen.add(job.stage);
      if (job.status === 'done' || job.status === 'failed') break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    assert.equal(job!.status, 'done', job!.error);
    assert.ok(seen.has('exploring') || seen.has('filming'), [...seen].join());
    assert.equal(job!.files.length, 8);
    const dir = await mkdtemp(join(tmpdir(), 'rr-dl-'));
    for (const f of job!.files) {
      const r = await fetch(`${base}${f}`);
      assert.equal(r.status, 200, f);
      await writeFile(join(dir, f.split('/').pop()!), Buffer.from(await r.arrayBuffer()));
    }
    const probe = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(dir, 'reel.mp4')]).toString();
    assert.match(probe, /h264,720,720/);
    assert.match(probe, /aac/);
    assert.ok(Math.abs(Number(probe.trim().split('\n').pop()) - 15) < 0.6, probe);
  } finally {
    await app.close();
    site.server.close();
  }
});

test('real jobs that cannot succeed fail in plain words and leave no broken video', { timeout: 200_000 }, async () => {
  const { createServer } = await import('node:http');
  const blank = createServer((_, res) => { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>Plain</title><h1>Just text</h1><p>Nothing to press here.</p>'); });
  await new Promise<void>((r) => blank.listen(0, '127.0.0.1', r));
  const gone = createServer(); await new Promise<void>((r) => gone.listen(0, '127.0.0.1', r));
  const goneUrl = `http://127.0.0.1:${(gone.address() as { port: number }).port}/`;
  await new Promise((r) => gone.close(r));
  const app = createApp({ dataDir: await mkdtemp(join(tmpdir(), 'rr-journey-')), allowLocalLinks: true, perHour: 20 });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const run = async (link: string) => {
    const { id } = (await (await fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link }) })).json()) as { id: string };
    for (let i = 0; i < 150; i++) {
      const j = (await (await fetch(`${base}/api/jobs/${id}`)).json()) as { status: string; error: string; files: string[] };
      if (j.status === 'done' || j.status === 'failed') return { j, id };
      await new Promise((r) => setTimeout(r, 1000));
    }
    throw new Error('job did not finish');
  };
  try {
    const a = await run(`http://127.0.0.1:${(blank.address() as { port: number }).port}/`);
    assert.equal(a.j.status, 'failed');
    assert.match(a.j.error, /moment|control|interact|enough/i, a.j.error);
    assert.deepEqual(a.j.files, []);
    assert.equal((await fetch(`${base}/api/jobs/${a.id}/files/reel.mp4`)).status, 404);
    const b = await run(goneUrl);
    assert.equal(b.j.status, 'failed');
    assert.ok(b.j.error.length > 10 && !/at \w+\.|node_modules|\/home\//.test(b.j.error), b.j.error);
  } finally {
    await app.close();
    blank.close();
  }
});
