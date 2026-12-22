// A1(C) and A3: the one place Chromium is started, what it is given, and that nothing else can start it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { BROWSER_ENV_ALLOWLIST, browserEnv, launchBrowser, sandboxPolicy, NETWORK_ARGS } from '../src/browser.ts';

const SECRETS = { GITHUB_TOKEN: 'ghp_FAKEFAKEFAKEFAKE0000', METRICS_TOKEN: 'metrics-FAKE-0000000000', DATABASE_URL: 'postgres://user:FAKEPW@db/x', SESSION_SECRET: 'sess-FAKE', AWS_SECRET_ACCESS_KEY: 'aws-FAKE', ANTHROPIC_API_KEY: 'sk-FAKE', DATA_DIR: '/srv/data' };

test('the browser environment is an allowlist: secrets and server settings never pass', () => {
  const env = browserEnv({ ...SECRETS, PATH: '/usr/bin', HOME: '/home/x', PLAYWRIGHT_BROWSERS_PATH: '/pw', LANG: 'C.UTF-8', NODE_OPTIONS: '--inspect', LD_PRELOAD: '/evil.so' } as NodeJS.ProcessEnv);
  assert.deepEqual(Object.keys(env).sort(), ['HOME', 'LANG', 'PATH', 'PLAYWRIGHT_BROWSERS_PATH']);
  for (const name of Object.keys(SECRETS)) assert.ok(!(name in env), name);
  assert.ok(!('NODE_OPTIONS' in env) && !('LD_PRELOAD' in env));
  assert.ok(BROWSER_ENV_ALLOWLIST.every((n) => !/TOKEN|SECRET|KEY|PASSWORD|DATABASE/i.test(n)), 'no allowlisted name looks like a secret');
});

test('launch settings: sandbox on, no sandbox-disabling flag, allowlisted env, every connection through the proxy', async () => {
  let seen: Record<string, unknown> = {};
  await launchBrowser({ env: { ...SECRETS, PATH: '/usr/bin' } as NodeJS.ProcessEnv, network: 'none', launcher: async (o) => { seen = o as Record<string, unknown>; return {} as never; } });
  assert.equal(seen.chromiumSandbox, true, 'Playwright turns the sandbox off unless this is exactly true');
  assert.ok(!(seen.args as string[]).some((a) => /no-sandbox|disable-setuid-sandbox|disable-web-security|single-process|remote-debugging-port/.test(a)));
  assert.deepEqual(Object.keys(seen.env as object), ['PATH']);
  assert.ok((seen.args as string[]).includes('--disable-quic') && (seen.args as string[]).some((a) => a.startsWith('--host-resolver-rules=MAP *')) && (seen.args as string[]).some((a) => a.includes('disable_non_proxied_udp')));
  assert.ok(((seen.proxy as { server: string }).server).startsWith('http://127.0.0.1:'));
  assert.equal((seen.proxy as { bypass: string }).bypass, '<-loopback>', 'loopback destinations are not exempt from the proxy');
  assert.ok(NETWORK_ARGS.length >= 3);
});

test('the sandbox can only be switched off by name, outside production, and never silently', () => {
  assert.deepEqual(sandboxPolicy({}), { sandbox: true });
  assert.deepEqual(sandboxPolicy({ NODE_ENV: 'production' }), { sandbox: true });
  assert.equal(sandboxPolicy({ REPOREEL_UNSANDBOXED_DEV: '0' }).sandbox, true);
  assert.equal(sandboxPolicy({ REPOREEL_UNSANDBOXED_DEV: 'true' }).sandbox, true, 'only the exact value 1 counts');
  const dev = sandboxPolicy({ REPOREEL_UNSANDBOXED_DEV: '1' });
  assert.equal(dev.sandbox, false); assert.match(dev.warning ?? '', /OFF/);
  assert.throws(() => sandboxPolicy({ REPOREEL_UNSANDBOXED_DEV: '1', NODE_ENV: 'production' }), /not allowed in production/);
});

test('no file starts Chromium except the shared helper, and nothing anywhere turns the sandbox off', () => {
  const root = join(import.meta.dirname, '..');
  const files: string[] = [];
  const walk = (dir: string) => { for (const name of readdirSync(dir)) { if (['node_modules', '.git', 'data', 'out'].includes(name)) continue; const p = join(dir, name); const s = statSync(p); if (s.isDirectory()) walk(p); else if (/\.(ts|mjs|js|json|yml|yaml|sh)$|Dockerfile$/.test(name)) files.push(p); } };
  for (const d of ['src', 'docker', '.github']) { try { walk(join(root, d)); } catch { /* absent */ } }
  files.push(join(root, 'Dockerfile'), join(root, 'package.json'));
  const launchers = /\b(chromium|firefox|webkit)\s*\.\s*(launch|launchPersistentContext|connect|connectOverCDP)\s*\(|_?electron\.launch|puppeteer/;
  for (const f of files) {
    const text = readFileSync(f, 'utf8'); const rel = relative(root, f);
    if (rel !== join('src', 'browser.ts')) assert.ok(!launchers.test(text), `${rel} starts a browser itself instead of using launchBrowser()`);
    assert.ok(!/--no-sandbox|--disable-setuid-sandbox|chromiumSandbox\s*:\s*false/.test(text.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '')) || rel === join('test', 'browser.test.ts'), `${rel} contains a sandbox-disabling setting`);
  }
  const helper = readFileSync(join(root, 'src', 'browser.ts'), 'utf8');
  assert.match(helper, /chromiumSandbox: policy\.sandbox/);
});

test('real Chromium receives none of the application secrets (read from the running browser process itself)', { timeout: 60_000 }, async () => {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries({ ...SECRETS, NODE_OPTIONS: '--max-old-space-size=300' })) { saved[k] = process.env[k]; process.env[k] = v; }
  const browser = await launchBrowser({ network: 'none' }); // the default environment is the real process.env, secrets included
  try {
    const page = await (await browser.newContext()).newPage();
    await page.setContent('<p>x</p>');
    const mine = process.pid;
    const found: string[] = [];
    for (const pid of readdirSync('/proc').filter((n) => /^\d+$/.test(n))) {
      let cmd = ''; try { cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8'); } catch { continue; }
      let ppid = 0; try { ppid = Number(/PPid:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1]); } catch { continue; }
      if (ppid !== mine || !/remote-debugging-pipe/.test(cmd)) continue;
      const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').filter(Boolean);
      assert.ok(env.length > 0, 'could read the browser process environment');
      assert.ok(env.some((e) => e.startsWith('PATH=')), 'the variables Chromium needs are there');
      for (const e of env) {
        const name = e.split('=')[0]!;
        assert.ok(!(name in SECRETS), `${name} must not reach Chromium`);
        assert.ok(!Object.values(SECRETS).some((v) => e.includes(v)), `a secret value leaked in ${name}`);
        assert.notEqual(name, 'NODE_OPTIONS');
      }
      found.push(pid);
    }
    assert.ok(found.length >= 1, 'found the Chromium browser process to inspect');
  } finally { await browser.close(); for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});
