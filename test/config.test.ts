import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { loadConfig } from '../src/server/config.ts';

test('defaults are safe: local only, small quotas', () => {
  const c = loadConfig({});
  assert.equal(c.host, '127.0.0.1');
  assert.equal(c.port, 8080);
  assert.equal(c.app.perHour, 5);
  assert.equal(c.app.publicUrl, undefined);
});

test('wrong settings stop the start and name the setting', () => {
  for (const [env, word] of [[{ PORT: 'abc' }, 'PORT'], [{ PORT: '70000' }, 'PORT'], [{ RATE_PER_HOUR: '-1' }, 'RATE_PER_HOUR'], [{ RETENTION_HOURS: '1.5' }, 'RETENTION_HOURS'], [{ PUBLIC_URL: 'reel.example/' }, 'PUBLIC_URL'], [{ METRICS_TOKEN: 'short' }, 'METRICS_TOKEN'], [{ PUBLIC_URL: 'https://a.example', COOKIE_SECURE: '0' }, 'COOKIE_SECURE']] as const) {
    assert.throws(() => loadConfig(env), new RegExp(word), JSON.stringify(env));
  }
});

test('good settings are read', () => {
  const c = loadConfig({ PORT: '9000', HOST: '0.0.0.0', PUBLIC_URL: 'https://reel.example', TRUST_PROXY: '1', COOKIE_SECURE: '1', METRICS_TOKEN: 'x'.repeat(24), BACKUP_EVERY_HOURS: '0' });
  assert.equal(c.port, 9000);
  assert.equal(c.app.trustProxy, true);
  assert.equal(c.app.secureCookies, true);
  assert.equal(c.app.backupEveryHours, 0);
});

test('the real server process refuses to start on a wrong setting, with a plain message', () => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/server/main.ts'], { env: { PATH: process.env.PATH, PORT: 'nope' }, encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname, timeout: 30_000 });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /PORT must be a whole number/);
});
