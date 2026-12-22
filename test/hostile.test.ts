import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { allowLocalOrigin } from '../src/egress.ts';
import { launchBrowser } from '../src/browser.ts';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { render } from '../src/render.ts';

const example = async () => JSON.parse(await readFile(new URL('../examples/tasks.storyboard.json', import.meta.url), 'utf8'));
const listen = (server: Server) => new Promise<number>((done) => server.listen(0, '127.0.0.1', () => done((server.address() as { port: number }).port)));

/** A page built to break the rules, and a second site that must never be reached. */
async function hostile(body: string) {
  const other: string[] = [];
  const elsewhere = createServer((req, res) => { other.push(`${req.method} ${req.url}`); res.writeHead(200).end('elsewhere'); });
  const otherPort = await listen(elsewhere);
  const mine: string[] = [];
  const site = createServer((req, res) => {
    mine.push(`${req.method} ${req.url}`);
    if (req.url === '/go') return void res.writeHead(302, { location: `http://127.0.0.1:${otherPort}/stolen` }).end();
    res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>t</title>${body}`);
  });
  const port = await listen(site);
  allowLocalOrigin(`http://127.0.0.1:${port}/`); // only the page's own port; the "elsewhere" port stays unreachable
  return { url: `http://127.0.0.1:${port}/`, mine, other, close: () => { site.close(); elsewhere.close(); } };
}

async function attempt(body: string, step: object, expected: RegExp) {
  const h = await hostile(body);
  try {
    const sb = await example();
    sb.url = h.url;
    sb.scenes[0].steps = [step];
    await assert.rejects(render(sb, await mkdtemp(join(tmpdir(), 'reel-'))), expected);
    assert.deepEqual(h.other, [], 'the other site was never contacted');
    return h;
  } finally {
    h.close();
  }
}

const T = { timeout: 120_000 };

test('a redirect to another site is stopped before it is followed', T, async () => {
  await attempt('<a id="x" href="/go">Next page</a>', { do: 'tap', target: '#x' }, /left|nothing changes|Scene 1/);
});

test('an empty aria-label cannot hide a destructive button', T, async () => {
  const h = await attempt('<button id="x" aria-label="">Delete everything</button>', { do: 'tap', target: '#x' }, /deletes, buys, sends/);
  assert.deepEqual(h.mine.filter((r) => !r.startsWith('GET /')), []);
});

test('a label held only in the surrounding link or in a title is still read', T, async () => {
  await attempt('<a href="/account/delete"><span id="x" style="display:block;width:50px;height:50px">x</span></a>', { do: 'tap', target: '#x' }, /deletes, buys, sends/);
  await attempt('<button id="x" title="Pay now">&#9733;</button>', { do: 'tap', target: '#x' }, /deletes, buys, sends/);
});

test('a button tied to a form from outside it counts as a submit', T, async () => {
  await attempt('<form id="f" action="/s"><input name="q"></form><button id="x" form="f">Go</button>', { do: 'tap', target: '#x' }, /submit a form/);
});

test('typing cannot press Enter', async () => {
  const sb = await example();
  sb.scenes[0].steps = [{ do: 'type', target: '#q', text: 'hi\n' }];
  const { validate } = await import('../src/storyboard.ts');
  assert.throws(() => validate(sb), /control characters/);
});

test('passwords and card fields are never typed into', T, async () => {
  await attempt('<input id="x" type="password">', { do: 'type', target: '#x', text: 'hello' }, /password, card or secret/);
  await attempt('<input id="x" autocomplete="cc-number">', { do: 'type', target: '#x', text: 'hello' }, /password, card or secret/);
});

test('a failed run leaves no video behind', T, async () => {
  const h = await hostile('<p>hi</p>');
  try {
    const out = await mkdtemp(join(tmpdir(), 'reel-'));
    const sb = await example();
    sb.url = h.url;
    sb.scenes[0].steps = [{ do: 'tap', target: '#nope' }];
    await assert.rejects(render(sb, out), /nothing visible/);
    const { readdir } = await import('node:fs/promises');
    assert.ok(!(await readdir(out)).includes('reel.mp4'));
  } finally {
    h.close();
  }
});

test('a page cannot make the browser reach a private network address', async () => {
  const { guard } = await import('../src/safety.ts');
  const html = '<!doctype html><img id="a" src="http://169.254.169.254/x.png"><img id="b" src="http://10.0.0.5/y.png"><p>hi</p>';
  const site = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done));
  const origin = `http://127.0.0.1:${(site.address() as { port: number }).port}`;
  allowLocalOrigin(origin);
  const browser = await launchBrowser();
  try {
    const context = await browser.newContext();
    const blocked = await guard(context, origin);
    const page = await context.newPage();
    await page.goto(origin);
    await page.waitForTimeout(500);
    assert.ok(blocked.some((b) => b.startsWith('PRIVATE http://169.254.169.254')), blocked.join(' | '));
    assert.ok(blocked.some((b) => b.startsWith('PRIVATE http://10.0.0.5')), blocked.join(' | '));
  } finally {
    await browser.close();
    site.close();
  }
});
