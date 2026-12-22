import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { LAYOUTS, outputSize, FORMATS } from '../src/layouts.ts';
import { render } from '../src/render.ts';
import { serve } from '../src/serve.ts';

const example = async () => JSON.parse(await readFile(new URL('../examples/tasks.storyboard.json', import.meta.url), 'utf8'));
const folder = new URL('../examples/tasks', import.meta.url).pathname;
const size = (f: string) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', f]).toString().trim();

test('every layout keeps the phone inside the frame, with even sizes', () => {
  for (const f of FORMATS) {
    const { W, H, screen: s } = LAYOUTS[f];
    assert.ok(s.x >= 0 && s.y >= 0 && s.x + s.w <= W && s.y + s.h <= H, f);
    for (const n of [W, H, s.x, s.y, s.w, s.h]) assert.equal(n % 2, 0, `${f} ${n}`);
  }
  assert.deepEqual(outputSize(LAYOUTS.landscape, 720), { w: 1280, h: 720, scale: 2 / 3 });
  assert.equal(outputSize(LAYOUTS.portrait, 720).w, 720);
});

test('square and wide videos are real and the right size', { timeout: 300_000 }, async () => {
  const site = await serve(folder);
  try {
    const sb = await example();
    sb.url = site.url;
    for (const [format, resolution, want] of [['square', 1080, '1080,1080'], ['landscape', 720, '1280,720']] as const) {
      const done = await render(sb, await mkdtemp(join(tmpdir(), 'reel-')), { format, resolution, silent: true });
      assert.equal(size(done.video), want);
      assert.ok(done.notes.some((n) => n.startsWith(want.replace(',', 'x'))), done.notes.join('|'));
    }
  } finally {
    site.server.close();
  }
});

test('an unknown format is refused in plain words', async () => {
  const sb = await example();
  await assert.rejects(render(sb, await mkdtemp(join(tmpdir(), 'reel-')), { format: 'tall' as never }), /Unknown format/);
});
