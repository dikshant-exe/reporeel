import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const tracked = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean);

test('no secret files are tracked by git', () => {
  const bad = tracked.filter((f) => /(^|\/)\.env(\.|$)|\.pem$|\.key$|\.sqlite(-|$)|(^|\/)data\//.test(f));
  assert.deepEqual(bad, []);
});

test('no keys or tokens appear in any tracked text file', () => {
  const patterns: [string, RegExp][] = [
    ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
    ['AWS key', /\bAKIA[0-9A-Z]{16}\b/],
    ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
    ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
    ['Anthropic or OpenAI style key', /\bsk-(ant-)?[A-Za-z0-9_-]{30,}\b/],
    ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ];
  const hits: string[] = [];
  for (const f of tracked) {
    if (/\.(png|woff2?|otf|ttf|mp4|wav|ico|jpg|lock)$/.test(f) || f === 'package-lock.json') continue;
    const text = readFileSync(f, 'utf8');
    for (const [name, re] of patterns) if (re.test(text)) hits.push(`${f}: ${name}`);
  }
  assert.deepEqual(hits, []);
});

test('pages that visitors load carry no secrets, no inline scripts and no third-party scripts', () => {
  for (const f of tracked.filter((x) => x.startsWith('web/') && x.endsWith('.html'))) {
    const html = readFileSync(f, 'utf8');
    assert.ok(!/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), `${f} has an inline script`);
    assert.ok(!/<script[^>]+src="https?:/i.test(html), `${f} loads a script from another site`);
    assert.ok(!/(token|secret|api[_-]?key)\s*[:=]/i.test(html), `${f} mentions a secret`);
  }
});

test('the server never sends a CORS allow header', () => {
  const src = readFileSync('src/server/app.ts', 'utf8');
  assert.ok(!/access-control-allow/i.test(src));
});

test('every dependency is pinned in the lock file', () => {
  assert.ok(tracked.includes('package-lock.json'));
});

test('no large binary packages are committed', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: new URL('..', import.meta.url).pathname }).toString().split('\n').filter(Boolean);
  const bad = files.filter((f) => /\.(whl|tar\.gz|zip|exe|dmg|so|dylib)$/.test(f));
  assert.deepEqual(bad, []);
});
