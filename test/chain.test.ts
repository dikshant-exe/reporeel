import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { allowLocalOrigin } from '../src/egress.ts';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scout } from '../src/scout.ts';
import { rank, toStoryboard } from '../src/director.ts';
import { validate } from '../src/storyboard.ts';

test('finds controls that only appear after typing and pressing Enter, and builds a valid storyboard from them', { timeout: 240_000 }, async () => {
  const html = await readFile(new URL('./site/todo.html', import.meta.url));
  const methods: string[] = [];
  const server = createServer((req, res) => { methods.push(req.method!); res.writeHead(200, { 'content-type': 'text/html' }).end(html); });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  allowLocalOrigin(url);
  try {
    const found = await scout(url, await mkdtemp(join(tmpdir(), 'reporeel-')));
    const input = found.trials.find((t) => t.kind === 'input');
    assert.ok(input?.enter, 'typing with Enter was tried');
    const follow = found.trials.filter((t) => t.prelude);
    assert.ok(follow.length >= 2, `follow-up moments after typing: ${found.trials.map((t) => t.label).join(', ')}`);
    assert.ok(follow.every((t) => t.changed > 0));
    const picks = rank(found.trials, found.title);
    const sb = toStoryboard(picks, { url, title: found.title });
    assert.doesNotThrow(() => validate(sb));
    assert.ok(sb.scenes.some((s) => s.steps.some((st) => st.do === 'type' && st.enter)), 'an Enter step is in the storyboard');
    assert.deepEqual([...new Set(methods)], ['GET']);
  } finally {
    server.close();
  }
});
