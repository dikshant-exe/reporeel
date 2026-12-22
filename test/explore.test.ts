import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { allowLocalOrigin } from '../src/egress.ts';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pick } from '../src/cli.ts';

test('explores a site without writing to it, and picks the real moments', { timeout: 180_000 }, async () => {
  const seen: string[] = [];
  const html = await readFile(new URL('./site/index.html', import.meta.url));
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'text/html' }).end(html);
  });
  server.on('upgrade', (req, socket) => { seen.push(`UPGRADE ${req.url}`); socket.destroy(); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  allowLocalOrigin(`http://127.0.0.1:${port}/`);
  const out = await mkdtemp(join(tmpdir(), 'reporeel-'));
  try {
    await pick(`http://127.0.0.1:${port}/`, out);
    const result = JSON.parse(await readFile(join(out, 'picks.json'), 'utf8'));
    const labels: string[] = result.picks.map((p: { label: string }) => p.label);
    assert.deepEqual(labels.slice(0, 2).sort(), ['Search cafes', 'Show cafes']);
    assert.ok(!labels.includes('Does nothing'));
    assert.ok(!labels.includes('How it works'), 'scrolling alone is not a moment');
    const failing = result.picks.find((p: { label: string }) => p.label === 'Find near me');
    assert.ok(!failing, 'an error state is never picked');
    assert.ok(!labels.includes('Dark mode'));
    assert.ok(result.skippedAsRisky.includes('Delete list'));
    assert.deepEqual(seen.filter((s) => !s.startsWith('GET ') || /delete|submit|write|beacon/.test(s)), []);
    assert.ok(result.blockedRequests.some((b: string) => b.includes('/write')), 'the sneaky POST was tried and blocked');
  } finally {
    server.close();
  }
});
