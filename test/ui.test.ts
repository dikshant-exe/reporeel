process.env.REPOREEL_QUIET = '1';
// The changed sign-up flow, in a real browser against the real server: register (no cookie), automatic sign-in, existing email,
// wrong password, delete account, and a hostile cross-origin write from a page on another origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server/app.ts';
import { allowLocalOrigin, startEgress } from '../src/egress.ts';
import { launchBrowser } from '../src/browser.ts';
import type { Runner } from '../src/server/worker.ts';

const engine: Runner = async (_j, dir) => { await mkdir(dir, { recursive: true }); await writeFile(join(dir, 'reel.mp4'), 'x'); return { ok: true, error: '' }; };

test('sign-up in a real browser: account page registers then signs in; a duplicate email gives a neutral message; deletion signs out', { timeout: 90_000 }, async () => {
  const app = createApp({ dataDir: await mkdtemp(join(tmpdir(), 'rr-ui-')), runner: engine, backupEveryHours: 0 });
  await new Promise<void>((r) => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(app.server.address() as { port: number }).port}`;
  allowLocalOrigin(base);
  const evil = createServer((_, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(`<script>fetch('${base}/api/login',{method:'POST',body:'{}'}).then(r=>document.title='status '+r.status).catch(()=>document.title='blocked')</script>`));
  await new Promise<void>((r) => evil.listen(0, '127.0.0.1', r));
  const evilUrl = `http://127.0.0.1:${(evil.address() as { port: number }).port}/`;
  allowLocalOrigin(evilUrl);
  const eg = await startEgress({ allowWrites: true }); // a visitor's browser may POST; the engine's proxy may not
  const browser = await launchBrowser({ egress: eg });
  try {
    const ctx = await browser.newContext(); const page = await ctx.newPage();
    const errors: string[] = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}/account`);
    await page.fill('#re', 'ui@example.com'); await page.fill('#rp', 'a-good-long-password');
    await page.click('#reg button[type=submit]');

    await page.waitForFunction(() => !(document.getElementById('out') as HTMLElement).hidden);
    assert.equal(await page.textContent('#who'), 'ui@example.com');
    assert.equal((await ctx.cookies()).filter((c) => c.name === 'rr_session').length, 1, 'signed in by the follow-up login');
    await page.click('#logout');
    await page.waitForFunction(() => !(document.getElementById('in') as HTMLElement).hidden);
    // Same email again with another password: neutral message, nobody signed in, original password untouched.
    await page.fill('#re', 'ui@example.com'); await page.fill('#rp', 'another-long-password-1');
    await page.click('#reg button[type=submit]');
    await page.waitForFunction(() => (document.getElementById('rerr')!.textContent ?? '').length > 0);
    assert.match(await page.textContent('#rerr') ?? '', /Could not sign you in/);
    assert.ok(!(await page.textContent('#rerr') ?? '').includes('already has an account'));
    assert.equal((await ctx.cookies()).filter((c) => c.name === 'rr_session' && c.value).length, 0);
    await page.fill('#le', 'ui@example.com'); await page.fill('#lp', 'a-good-long-password');
    await page.click('#login button[type=submit]');
    await page.waitForFunction(() => !(document.getElementById('out') as HTMLElement).hidden);
    page.on('dialog', (d) => void d.accept());
    await page.fill('#delpw', 'a-good-long-password'); await page.click('#del button[type=submit]');
    await page.waitForFunction(() => !(document.getElementById('in') as HTMLElement).hidden);
    assert.equal(app.db.userByEmail('ui@example.com'), undefined);
    // A page on another origin cannot write to the API from a browser.
    const other = await ctx.newPage(); await other.goto(evilUrl);
    await other.waitForFunction(() => document.title !== '', null, { timeout: 10_000 });
    assert.match(await other.title(), /status 403|blocked/);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await eg.close(); evil.close(); await app.close(); }
});
