import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assertPublicUrl, hostIsPublic, isPrivateIp } from '../src/netguard.ts';

test('private, loopback, link-local and metadata addresses are refused', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '224.0.0.1']) {
    assert.ok(isPrivateIp(ip), ip);
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) assert.ok(!isPrivateIp(ip), ip);
});

test('links that point inside a network are rejected with a plain reason', async () => {
  for (const u of ['http://127.0.0.1/', 'http://localhost:3000/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://2130706433/', 'http://0x7f.1/', 'http://foo.internal/']) {
    await assert.rejects(assertPublicUrl(u), /not a public website/, u);
  }
  await assert.rejects(assertPublicUrl('file:///etc/passwd'), /Only http/);
  await assert.rejects(assertPublicUrl('ftp://example.com/'), /Only http/);
  await assert.rejects(assertPublicUrl('https://user:pw@example.com/'), /user name or password/);
  await assert.rejects(assertPublicUrl('not a link'), /not a valid link/);
});

test('a host that does not resolve is refused', async () => {
  assert.equal(await hostIsPublic('this-name-does-not-exist.invalid'), false);
});

import { finalUrl } from '../src/netguard.ts';

test('finalUrl follows an http to https redirect and returns the real address', async () => {
  const seen: string[] = [];
  const fake = (async (u: URL | string) => {
    seen.push(String(u));
    return String(u).startsWith('http:')
      ? new Response(null, { status: 301, headers: { location: 'https://8.8.8.8/app/' } })
      : new Response('ok', { status: 200 });
  }) as unknown as typeof fetch;
  assert.equal((await finalUrl('http://8.8.8.8/', fake)).href, 'https://8.8.8.8/app/');
  assert.equal(seen.length, 2);
});

test('finalUrl refuses a redirect into a private address', async () => {
  const fake = (async () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/' } })) as unknown as typeof fetch;
  await assert.rejects(finalUrl('https://8.8.8.8/', fake), /not a public website/);
});

test('finalUrl explains a site that errors', async () => {
  const fake = (async () => new Response('no', { status: 500 })) as unknown as typeof fetch;
  await assert.rejects(finalUrl('https://8.8.8.8/', fake), /answered 500/);
});
