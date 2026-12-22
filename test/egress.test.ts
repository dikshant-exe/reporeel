// A2: where the browser and RepoReel itself may connect. Deterministic: names are resolved by stand-in resolvers,
// and real local servers play the part of the "internet" and of the internal services that must stay unreachable.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { allowLocalOrigin, decide, forgetLocalOrigins, isAllowedLocal, startEgress } from '../src/egress.ts';
import { assertPublicUrl, finalUrl, guardedFetch, hostIsPublic, isPrivateIp } from '../src/netguard.ts';
import { launchBrowser } from '../src/browser.ts';
import { guard } from '../src/safety.ts';

const listen = (body: string | ((url: string) => { status: number; headers?: Record<string, string>; body?: string })): Promise<{ server: Server; port: number }> => new Promise((resolve) => {
  const server = createServer((req, res) => {
    const r = typeof body === 'string' ? { status: 200, body } : body(req.url ?? '/');
    res.writeHead(r.status, { 'content-type': 'text/html', ...(r.headers ?? {}) }); res.end(r.body ?? '');
  }).listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port }));
});

test('address classification: only ordinary public addresses pass', () => {
  const blocked = [
    // IPv4 special use
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.255', '127.0.0.1', '127.255.255.254', '169.254.169.254', '172.16.0.1', '172.31.255.255',
    '192.0.0.1', '192.0.2.1', '192.88.99.1', '192.168.0.1', '198.18.0.1', '198.19.255.255', '198.51.100.1', '203.0.113.1', '224.0.0.1', '239.255.255.255', '240.0.0.1', '255.255.255.255',
    // IPv6: loopback, unspecified, link-local, unique-local, site-local, multicast
    '::1', '::', 'fe80::1', 'febf::1', 'fc00::1', 'fd12:3456::1', 'fec0::1', 'ff02::1', 'ff0e::1',
    // IPv4-mapped and IPv4-compatible, in every spelling
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:a00:1', '::ffff:169.254.169.254', '::ffff:c0a8:1', '0:0:0:0:0:ffff:7f00:1', '::7f00:1', '::127.0.0.1', '::10.0.0.1', '::a9fe:a9fe', '::1.2.3.4', '0:0:0:0:0:0:7f00:1',
    // 6to4, Teredo, NAT64, documentation, benchmarking, ORCHID
    '2002:7f00:1::', '2002:a9fe:a9fe::', '2002:808:808::', '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '64:ff9b::7f00:1', '64:ff9b::808:808', '2001:db8::1', '2001:2::1', '2001:10::1', '3fff::1',
    // not addresses
    '', 'localhost', 'example.com', '1.2.3', '1.2.3.4.5', '256.1.1.1', 'fe80::1%eth0', '[::1]', '::g', '1::2::3', '0x7f.0.0.1', '017700000001', '2130706433',
  ];
  for (const ip of blocked) assert.equal(isPrivateIp(ip), true, `${JSON.stringify(ip)} must be refused`);
  const allowed = ['1.1.1.1', '8.8.8.8', '93.184.216.34', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '192.0.1.1', '198.17.255.255', '198.20.0.1', '223.255.255.255', '2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:81b::200e', '2620:fe::fe', '2001:200::1', '::ffff:8.8.8.8', '::ffff:808:808'];
  for (const ip of allowed) assert.equal(isPrivateIp(ip), false, `${ip} is an ordinary public address`);
});

test('the link http://[::7f00:1]/ and its relatives are not accepted', async () => {
  for (const u of ['http://[::7f00:1]/', 'http://[::127.0.0.1]/', 'http://[::ffff:127.0.0.1]/', 'http://[2002:7f00:1::]/', 'http://[64:ff9b::7f00:1]/', 'http://127.1/', 'http://0x7f.1/', 'http://2130706433/', 'http://0177.0.0.1/', 'http://localhost./', 'http://x.localhost/', 'http://169.254.169.254/latest/meta-data/', 'http://[fd00::1]/', 'file:///etc/passwd', 'ftp://example.com/', 'javascript:alert(1)', 'http://user:pw@example.com/'])
    await assert.rejects(assertPublicUrl(u, async () => ['93.184.216.34']), /./, u);
  assert.ok(await assertPublicUrl('http://[2606:4700:4700::1111]/'));
});

test('a name is accepted only if every answer is public (multiple answers, failures, odd answers)', async () => {
  assert.equal(await hostIsPublic('a.example', async () => ['93.184.216.34']), true);
  assert.equal(await hostIsPublic('a.example', async () => ['93.184.216.34', '2606:4700:4700::1111']), true);
  assert.equal(await hostIsPublic('a.example', async () => ['93.184.216.34', '10.0.0.5']), false, 'one private answer poisons the set');
  assert.equal(await hostIsPublic('a.example', async () => ['2606:4700:4700::1111', '::1']), false);
  assert.equal(await hostIsPublic('a.example', async () => ['93.184.216.34', '::7f00:1']), false);
  assert.equal(await hostIsPublic('a.example', async () => []), false);
  assert.equal(await hostIsPublic('a.example', async () => { throw new Error('nxdomain'); }), false);
});

test('redirects: every hop is checked, so a redirect to a private place is refused', async () => {
  const seen: string[] = [];
  const fake = (async (u: URL | string) => {
    seen.push(String(u));
    const url = String(u);
    if (url.startsWith('http://93.184.216.34')) return new Response(null, { status: 302, headers: { location: 'http://[::7f00:1]/admin' } });
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  await assert.rejects(finalUrl('http://93.184.216.34/', fake), /not a public website|valid link/);
  assert.deepEqual(seen, ['http://93.184.216.34/'], 'the private hop must never be requested');
  const chain = (async (u: URL | string) => {
    const url = String(u);
    if (url === 'https://93.184.216.34/') return new Response(null, { status: 302, headers: { location: '/next' } });
    if (url === 'https://93.184.216.34/next') return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } });
    return new Response(null, { status: 200 });
  }) as typeof fetch;
  await assert.rejects(finalUrl('https://93.184.216.34/', chain), /not a public website/);
});

test('RepoReel\'s own requests check the address when they connect (numeric hosts and names)', async () => {
  const { server, port } = await listen('INTERNAL');
  try {
    await assert.rejects(guardedFetch(`http://127.0.0.1:${port}/`), /not a public address/, 'numeric loopback');
    await assert.rejects(guardedFetch(`http://[::1]:${port}/`), /not a public address/, 'numeric IPv6 loopback');
    await assert.rejects(guardedFetch(`http://localhost:${port}/`), /not a public website|EBLOCKED|ECONNREFUSED|ENOTFOUND/, 'a name that resolves to loopback');
  } finally { server.close(); }
});

test('the connection door decides once per request and connects to the address it checked (DNS rebinding)', async () => {
  const internal = await listen('INTERNAL-ADMIN-PANEL');
  const outside = await listen('OUTSIDE-WORLD');
  let calls = 0;
  const dialed: string[] = [];
  // A hostile name: the first answer is public, every later answer is loopback.
  const rebinding = async () => (++calls === 1 ? ['93.184.216.34'] : ['127.0.0.1']);
  const eg = await startEgress({ resolver: rebinding, dial: (address, port) => { dialed.push(`${address}:${port}`); return connect({ host: '127.0.0.1', port: address === '93.184.216.34' ? outside.port : internal.port }); } });
  const connectThrough = (target: string) => new Promise<{ status: string; body: string }>((resolve, reject) => {
    const s: Socket = connect(Number(new URL(eg.url).port), '127.0.0.1');
    let data = '';
    s.on('error', reject);
    s.on('connect', () => s.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    s.on('data', (c) => { data += c; if (data.includes('\r\n\r\n') && data.startsWith('HTTP/1.1 200')) s.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'); });
    s.on('close', () => resolve({ status: data.split('\r\n')[0]!, body: data }));
  });
  try {
    const first = await connectThrough('rebind.example:80');
    assert.match(first.status, /200/); assert.match(first.body, /OUTSIDE-WORLD/);
    const second = await connectThrough('rebind.example:80');
    assert.match(second.status, /403/);
    assert.ok(!second.body.includes('INTERNAL-ADMIN-PANEL'));
    assert.deepEqual(dialed, ['93.184.216.34:80'], 'only the checked public address was ever dialled');
    assert.equal(calls, 2, 'one lookup per connection, no second lookup between check and use');
    assert.ok(eg.blocked.some((b) => b.includes('non-public address (127.0.0.1)')));
  } finally { await eg.close(); internal.server.close(); outside.server.close(); }
});

test('exact local origin: the registered host and port work, every other loopback port does not', async () => {
  forgetLocalOrigins();
  const a = await listen('A'); const b = await listen('B');
  try {
    allowLocalOrigin(`http://127.0.0.1:${a.port}/`);
    assert.deepEqual(await decide('127.0.0.1', a.port), { ok: true, address: '127.0.0.1' });
    assert.equal((await decide('127.0.0.1', b.port)).ok, false, 'another port on the same address');
    assert.equal((await decide('127.0.0.2', a.port)).ok, false, 'another loopback address, same port');
    assert.equal((await decide('localhost', a.port)).ok, false, 'a name is never the exception');
    assert.equal((await decide('::1', a.port)).ok, false);
    assert.equal(isAllowedLocal(`http://127.0.0.1:${a.port}/x`), true);
    assert.equal(isAllowedLocal(`http://127.0.0.1:${b.port}/x`), false);
    assert.equal(isAllowedLocal(`http://localhost:${a.port}/x`), false);
    assert.equal((await decide('10.0.0.1', 80)).ok, false);
    assert.equal((await decide('93.184.216.34', 443, async () => [])).ok, true);
    assert.equal((await decide('x.example', 0)).ok, false);
  } finally { forgetLocalOrigins(); a.server.close(); b.server.close(); }
});

test('real Chromium: the local origin loads, other loopback ports, redirects and page scripts cannot reach anything else', { timeout: 120_000 }, async () => {
  forgetLocalOrigins();
  const secret = await listen('<h1>OTHER-PORT-SECRET</h1>');
  const site = await listen((url) => url === '/go' ? { status: 302, headers: { location: `http://127.0.0.1:${secret.port}/` } } : { status: 200, body: `<h1>SITE-OK</h1><img src="http://127.0.0.1:${secret.port}/pixel.png"><script>fetch('http://127.0.0.1:${secret.port}/x',{mode:'no-cors'}).catch(()=>{});</script>` });
  allowLocalOrigin(`http://127.0.0.1:${site.port}/`);
  const eg = await startEgress();
  const browser = await launchBrowser({ egress: eg });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const blocked = await guard(context, `http://127.0.0.1:${site.port}`);
    const page = await context.newPage();
    const res = await page.goto(`http://127.0.0.1:${site.port}/`);
    assert.equal(res?.status(), 200);
    assert.match(await page.textContent('body') ?? '', /SITE-OK/);
    await page.waitForTimeout(500);
    // A redirect to another loopback port, and a direct visit, both fail.
    const toOther = await page.goto(`http://127.0.0.1:${site.port}/go`).then((r) => r?.status() ?? 0, () => 0);
    assert.ok(toOther !== 200, 'the redirect to the other port must not load');
    await page.waitForTimeout(300);
    assert.ok(!((await page.content().catch(() => '')).includes('OTHER-PORT-SECRET')));
    const direct = await page.goto(`http://127.0.0.1:${secret.port}/`).then((r) => r?.status() ?? 0, () => 0);
    assert.ok(direct !== 200);
    assert.ok(blocked.some((b) => b.includes(String(secret.port))), `the guard recorded the blocked requests: ${blocked.join(' | ')}`);
    assert.ok(eg.blocked.some((b) => b.includes(String(secret.port))) || blocked.length > 0);
  } finally { await browser.close(); await eg.close(); forgetLocalOrigins(); site.server.close(); secret.server.close(); }
});

test('real Chromium: a hostile name that turns to loopback after the first answer never reaches the internal service', { timeout: 120_000 }, async () => {
  forgetLocalOrigins();
  const outside = await listen('<h1>PUBLIC-SITE</h1>');
  const internal = await listen('<h1>INTERNAL-ADMIN</h1>');
  let n = 0;
  const eg = await startEgress({
    resolver: async () => (++n === 1 ? ['93.184.216.34'] : ['127.0.0.1']),
    dial: (address, _port) => connect({ host: '127.0.0.1', port: address === '93.184.216.34' ? outside.port : internal.port }),
  });
  const browser = await launchBrowser({ egress: eg });
  try {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    const first = await page.goto('http://rebind.example/');
    assert.equal(first?.status(), 200);
    assert.match(await page.textContent('body') ?? '', /PUBLIC-SITE/);
    const again = await page.goto('http://rebind.example/other').then((r) => r?.status() ?? 0, () => 0);
    assert.notEqual(again, 200);
    await page.waitForTimeout(300);
    assert.ok(!((await page.content().catch(() => '')).includes('INTERNAL-ADMIN')));
    assert.ok(eg.blocked.length > 0);
  } finally { await browser.close(); await eg.close(); outside.server.close(); internal.server.close(); }
});

test('proxy decisions for IPv6: public v6 passes, loopback/ULA/link-local/mapped/6to4 answers are refused, mixed answers refused', async () => {
  const ok = await decide('v6.example', 443, async () => ['2606:4700:4700::1111']);
  assert.deepEqual(ok, { ok: true, address: '2606:4700:4700::1111' });
  for (const bad of ['::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '::ffff:7f00:1', '2002:7f00:1::', '::7f00:1', '64:ff9b::a00:1'])
    assert.equal((await decide('v6.example', 443, async () => [bad])).ok, false, bad);
  assert.equal((await decide('v6.example', 443, async () => ['2606:4700:4700::1111', 'fd00::1'])).ok, false, 'one private answer refuses the name');
  for (const lit of ['[::1]', '[fd00::1]', '[::ffff:127.0.0.1]', '[::7f00:1]']) assert.equal((await decide(lit, 80)).ok, false, lit);
});

test('proxy does not follow redirects itself and refuses non-GET plain http, CONNECT to private literals, and absolute-URL tricks', async () => {
  const eg = await startEgress({ resolver: async () => ['93.184.216.34'], dial: () => { throw new Error('must not dial'); } });
  const raw = (payload: string) => new Promise<string>((resolve) => { const s = connect(Number(new URL(eg.url).port), '127.0.0.1'); let d = ''; s.on('data', (c) => (d += c)); s.on('close', () => resolve(d)); s.on('error', () => resolve(d)); s.write(payload); setTimeout(() => s.destroy(), 800); });
  try {
    assert.match(await raw('POST http://x.example/ HTTP/1.1\r\nHost: x.example\r\nContent-Length: 0\r\n\r\n'), /403/);
    assert.match(await raw('CONNECT 169.254.169.254:80 HTTP/1.1\r\nHost: x\r\n\r\n'), /403/);
    assert.match(await raw('CONNECT [::1]:80 HTTP/1.1\r\nHost: x\r\n\r\n'), /403/);
    assert.match(await raw('CONNECT 127.0.0.1:22 HTTP/1.1\r\nHost: x\r\n\r\n'), /403/);
    assert.match(await raw('GET http://[::7f00:1]/ HTTP/1.1\r\nHost: x\r\n\r\n'), /403/);
    assert.match(await raw('GET /relative HTTP/1.1\r\nHost: x\r\n\r\n'), /400/);
  } finally { await eg.close(); }
});
