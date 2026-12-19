import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkLogo } from '../src/brand.ts';
import { render } from '../src/render.ts';
import { serve } from '../src/serve.ts';
import { createApp } from '../src/server/app.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAEUlEQVR4nGP4z8Dwn4GBgQEAFAAC/5Zy3QAAAABJRU5ErkJggg==', 'base64');
const tmp = () => mkdtemp(join(tmpdir(), 'rr-brand-'));

test('a logo must really be a small PNG or JPEG', async () => {
  const d = await tmp();
  await writeFile(join(d, 'a.png'), PNG);
  assert.equal(await checkLogo(join(d, 'a.png')), 'png');
  await writeFile(join(d, 'b.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
  assert.equal(await checkLogo(join(d, 'b.jpg')), 'jpg');
  await writeFile(join(d, 'evil.png'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  await assert.rejects(checkLogo(join(d, 'evil.png')), /PNG or JPEG/);
  await writeFile(join(d, 'big.png'), Buffer.concat([PNG, Buffer.alloc(1_100_000)]));
  await assert.rejects(checkLogo(join(d, 'big.png')), /1 MB/);
  await assert.rejects(checkLogo(join(d, 'missing.png')), /not be found/);
  await assert.rejects(checkLogo(d), /must be a file/);
});

test('the site refuses odd brand text, colours and lengths', async () => {
  const dataDir = await tmp();
  const app = createApp({ dataDir, runner: async () => ({ ok: true, error: '' }) });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  const post = (extra: object) => fetch(`${base}/api/jobs`, { method: 'POST', body: JSON.stringify({ link: 'https://github.com/a/b', ...extra }) });
  try {
    for (const bad of [{ accent: 'red' }, { accent: '#12' }, { length: 'long' }, { title: '--silent' }, { title: '<script>' }, { cta: 'x'.repeat(41) }]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
    assert.equal((await post({ accent: '#ff8800', length: 'short', title: 'My App', cta: 'Get it now!' })).status, 202);
  } finally { await app.close(); }
});

test('brand colour and logo reach the picture', { timeout: 200_000 }, async () => {
  const site = await serve(new URL('../examples/tasks', import.meta.url).pathname);
  try {
    const sb = JSON.parse(await readFile(new URL('../examples/tasks.storyboard.json', import.meta.url), 'utf8'));
    sb.url = site.url; sb.accent = '#ff8800'; sb.hook.title = 'Acme Tasks'; sb.end.text = 'Get Acme';
    const d = await tmp();
    await writeFile(join(d, 'logo.png'), PNG);
    const done = await render(sb, join(d, 'out'), { silent: true, logo: join(d, 'logo.png') });
    const f = join(d, 'frame.png');
    // The end card (last 3 seconds) carries the brand colour on its tag line.
    const raw = execFileSync('ffmpeg', ['-v', 'error', '-ss', '18.5', '-i', done.video, '-frames:v', '1', '-vf', 'scale=270:480', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 24 });
    let orange = 0;
    for (let i = 0; i + 2 < raw.length; i += 3) if (raw[i]! > 200 && raw[i + 1]! > 90 && raw[i + 1]! < 190 && raw[i + 2]! < 90) orange++;
    assert.ok(orange > 20, `expected brand-coloured pixels on the end card, found ${orange}`);
    await assert.rejects(render(sb, join(d, 'out2'), { silent: true, logo: join(d, 'missing.png') }), /logo/i);
  } finally { site.server.close(); }
});
