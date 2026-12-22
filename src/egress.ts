import { createServer, request as httpRequest, type IncomingHttpHeaders, type Server } from 'node:http';
import { connect, isIP, type Socket } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isGlobalUnicast } from './netguard.ts';

/**
 * The only door out of the browser.
 *
 * Chromium looks names up for itself, so a hostile DNS server could tell RepoReel "public address" and then tell
 * Chromium "127.0.0.1". To close that gap Chromium is told to send everything through this small proxy. The proxy
 * looks the name up once, refuses the request unless EVERY answer is a public address, and then connects to the
 * very address it checked. There is no second lookup to trick. Loopback is refused too, except for the exact
 * host:port pairs a job has registered (the local server that serves a repository's own website).
 *
 * This is one layer. A deployment must still block private ranges at the network (see docs/DEPLOY.md).
 */

const localOrigins = new Set<string>();
const key = (host: string, port: number | string) => `${host.replace(/^\[|\]$/g, '').toLowerCase()}:${port}`;

/** Registers one exact local address (a URL or origin) that the browser may reach. Nothing else on loopback becomes reachable. */
export function allowLocalOrigin(url: string): string {
  const u = new URL(url);
  const port = u.port || (u.protocol === 'https:' ? '443' : '80');
  localOrigins.add(key(u.hostname, port));
  return key(u.hostname, port);
}
export const forgetLocalOrigins = (): void => localOrigins.clear();
export function forgetLocalOrigin(url: string): void { const u = new URL(url); localOrigins.delete(key(u.hostname, u.port || (u.protocol === 'https:' ? '443' : '80'))); }
/** True only for an address registered with allowLocalOrigin: exact scheme-less host and port, and an IP literal. */
export function isAllowedLocal(url: string): boolean {
  try { const u = new URL(url); return isIP(u.hostname.replace(/^\[|\]$/g, '')) !== 0 && localOrigins.has(key(u.hostname, u.port || (u.protocol === 'https:' ? '443' : '80'))); } catch { return false; }
}

export type Resolver = (host: string) => Promise<string[]>;
const systemResolver: Resolver = async (host) => (await dnsLookup(host, { all: true })).map((a) => a.address);

export type Decision = { ok: true; address: string } | { ok: false; reason: string };

/** Decides, once, where a connection to host:port may go. The returned address is the one to connect to. */
export async function decide(host: string, port: number, resolver: Resolver = systemResolver): Promise<Decision> {
  const bare = host.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!bare || !Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, reason: 'bad address' };
  if (localOrigins.has(key(bare, port)) && isIP(bare)) return { ok: true, address: bare };
  if (isIP(bare)) return isGlobalUnicast(bare) ? { ok: true, address: bare } : { ok: false, reason: `${bare} is not a public address` };
  if (bare === 'localhost' || bare.endsWith('.localhost') || bare.endsWith('.local') || bare.endsWith('.internal')) return { ok: false, reason: `${bare} is a local name` };
  let answers: string[];
  try { answers = await resolver(bare); } catch { return { ok: false, reason: `${bare} did not resolve` }; }
  if (answers.length === 0) return { ok: false, reason: `${bare} did not resolve` };
  const bad = answers.find((a) => !isGlobalUnicast(a));
  if (bad) return { ok: false, reason: `${bare} points to a non-public address (${bad})` };
  return { ok: true, address: answers[0]! };
}

export interface Egress { url: string; server: Server; blocked: string[]; close(): Promise<void> }

const HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
const clean = (h: IncomingHttpHeaders): IncomingHttpHeaders => Object.fromEntries(Object.entries(h).filter(([k]) => !HOP.has(k.toLowerCase())));

export async function startEgress(options: { /** Tests that drive RepoReel's own website (which needs POST). The engine never sets this: it must stay read-only. */ allowWrites?: boolean; resolver?: Resolver; idleSeconds?: number; dial?: (address: string, port: number) => Socket } = {}): Promise<Egress> {
  const resolver = options.resolver ?? systemResolver;
  const idle = (options.idleSeconds ?? 60) * 1000;
  const dial = options.dial ?? ((address, port) => connect({ host: address, port }));
  const blocked: string[] = [];
  const sockets = new Set<Socket>();
  const track = (s: Socket) => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.setTimeout(idle, () => s.destroy()); };

  const server = createServer(async (req, res) => {
    let target: URL;
    try { target = new URL(req.url ?? ''); } catch { res.writeHead(400).end('absolute URL required'); return; }
    if (target.protocol !== 'http:') { res.writeHead(400).end('only http through this door (https uses CONNECT)'); return; }
    if (!options.allowWrites && !['GET', 'HEAD', 'OPTIONS'].includes(req.method ?? '')) { blocked.push(`${req.method} ${target.host}`); res.writeHead(403).end('read-only'); return; }
    const d = await decide(target.hostname, Number(target.port || 80), resolver);
    if (!d.ok) { blocked.push(`${target.host}: ${d.reason}`); res.writeHead(403).end('blocked'); return; }
    const upPort = Number(target.port || 80);
    const up = httpRequest({ createConnection: () => dial(d.address, upPort), method: req.method, path: target.pathname + target.search, headers: { ...clean(req.headers), host: target.host } }, (r) => {
      res.writeHead(r.statusCode ?? 502, clean(r.headers));
      r.pipe(res);
    });
    up.setTimeout(idle, () => up.destroy());
    up.on('socket', track);
    up.on('error', () => { if (!res.headersSent) res.writeHead(502).end('bad gateway'); else res.destroy(); });
    req.pipe(up);
  });

  server.on('connect', async (req, client: Socket, head) => {
    track(client);
    client.on('error', () => client.destroy());
    const m = /^(\[[^\]]+\]|[^:]+):(\d+)$/.exec(req.url ?? '');
    if (!m) { client.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return; }
    const d = await decide(m[1]!, Number(m[2]), resolver);
    if (!d.ok) { blocked.push(`${m[1]}:${m[2]}: ${d.reason}`); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const up = dial(d.address, Number(m[2]));
    track(up);
    up.on('error', () => { if (!client.destroyed) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n'); });
    up.on('connect', () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) up.write(head);
      up.pipe(client); client.pipe(up);
    });
    client.on('close', () => up.destroy());
    up.on('close', () => client.destroy());
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}`, server, blocked,
    close: () => new Promise<void>((resolve) => { for (const s of sockets) s.destroy(); server.close(() => resolve()); }),
  };
}
