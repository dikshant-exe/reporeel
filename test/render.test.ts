import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { allowLocalOrigin } from '../src/egress.ts';
import { render } from '../src/render.ts';
import { serve } from '../src/serve.ts';
import { verify } from '../src/verify.ts';

const example = async () => JSON.parse(await readFile(new URL('../examples/tasks.storyboard.json', import.meta.url), 'utf8'));
const folder = new URL('../examples/tasks', import.meta.url).pathname;

test('a storyboard becomes a real 20 second vertical video', { timeout: 240_000 }, async () => {
  const site = await serve(folder);
  try {
    const sb = await example();
    sb.url = site.url;
    const out = await mkdtemp(join(tmpdir(), 'reel-'));
    const done = await render(sb, out);
    assert.ok((await stat(done.video)).size > 100_000);
    assert.ok((await stat(done.thumbnail)).size > 10_000);
    assert.match(await readFile(done.caption, 'utf8'), /RepoReel/);
    assert.ok(done.notes.some((n) => n.includes('1080x1920, 20.0s')));
  } finally {
    site.server.close();
  }
});

test('refuses to tap anything that submits a form or sounds destructive', { timeout: 120_000 }, async () => {
  const html = '<!doctype html><title>x</title><form method="post"><input name="a"><button>Save</button></form><button id="d">Delete everything</button><button id="ok">Fine</button>';
  const seen: string[] = [];
  const server = createServer((req, res) => { seen.push(`${req.method} ${req.url}`); res.writeHead(200, { 'content-type': 'text/html' }).end(html); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  allowLocalOrigin(url); // this test's own site is the one local address the browser may reach
  try {
    for (const [target, reason] of [['form button', /submit a form/], ['#d', /deletes, buys, sends/]] as const) {
      const sb = await example();
      sb.url = url;
      sb.scenes[0].steps = [{ do: 'tap', target: target === 'form button' ? 'form button' : target }];
      await assert.rejects(render(sb, await mkdtemp(join(tmpdir(), 'reel-'))), reason);
    }
    assert.deepEqual(seen.filter((s) => !s.startsWith('GET ')), [], 'nothing but GET reached the site');
  } finally {
    server.close();
  }
});

test('a missing button fails loudly in plain English', { timeout: 120_000 }, async () => {
  const site = await serve(folder);
  try {
    const sb = await example();
    sb.url = site.url;
    sb.scenes[2].steps = [{ do: 'tap', target: '#nope' }];
    await assert.rejects(render(sb, await mkdtemp(join(tmpdir(), 'reel-'))), /Scene 3: nothing visible matches "#nope"/);
  } finally {
    site.server.close();
  }
});

test('the checker rejects a video that is the wrong size', { timeout: 60_000 }, async () => {
  const { execFileSync } = await import('node:child_process');
  const bad = join(await mkdtemp(join(tmpdir(), 'bad-')), 'bad.mp4');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=white:s=640x360:d=20', '-pix_fmt', 'yuv420p', bad]);
  await assert.rejects(verify(bad), /not 1080x1920/);
});

test('says plainly when ffmpeg is missing', { timeout: 60_000 }, async () => {
  const saved = process.env.PATH;
  process.env.PATH = '/nonexistent';
  try {
    await assert.rejects(render(await example(), await mkdtemp(join(tmpdir(), 'reel-'))), /ffmpeg is not installed/);
  } finally {
    process.env.PATH = saved;
  }
});
