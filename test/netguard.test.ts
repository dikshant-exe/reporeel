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
