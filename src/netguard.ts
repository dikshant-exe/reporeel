import { lookup, type LookupAddress } from 'node:dns';
import { lookup as lookupAsync } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

/** Parses an IPv4 or IPv6 address into 4 or 16 bytes. Anything that is not exactly an address (zone ids, brackets, odd forms) gives undefined. */
export function ipBytes(input: string): Uint8Array | undefined {
  const kind = isIP(input);
  if (kind === 4) return Uint8Array.from(input.split('.').map(Number));
  if (kind !== 6) return undefined;
  let text = input.toLowerCase();
  const out = new Uint8Array(16);
  // An IPv4 address written at the end ("::ffff:1.2.3.4") becomes two 16-bit groups first.
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (tail) {
    const v4 = ipBytes(tail[1]!);
    if (!v4) return undefined;
    text = text.slice(0, -tail[1]!.length) + ((v4[0]! << 8) | v4[1]!).toString(16) + ':' + ((v4[2]! << 8) | v4[3]!).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (groups.length !== 8) return undefined;
  groups.forEach((g, i) => {
    if (!/^[0-9a-f]{1,4}$/.test(g)) throw new Error('bad group');
    const n = parseInt(g, 16);
    out[i * 2] = n >> 8; out[i * 2 + 1] = n & 255;
  });
  return out;
}

type Range = [prefix: string, bits: number];
const inRange = (bytes: Uint8Array, [prefix, bits]: Range): boolean => {
  const p = ipBytes(prefix)!;
  for (let i = 0; i < bits; i++) if (((bytes[i >> 3]! >> (7 - (i & 7))) & 1) !== ((p[i >> 3]! >> (7 - (i & 7))) & 1)) return false;
  return true;
};

/** IPv4 blocks that are not ordinary public internet addresses (IANA special-purpose registry, plus multicast and reserved). */
const V4_SPECIAL: Range[] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];
/** Of IPv6, only global unicast (2000::/3) can be reached, minus the parts of it set aside for special uses. */
const V6_GLOBAL: Range = ['2000::', 3];
const V6_SPECIAL_INSIDE_GLOBAL: Range[] = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20], ['2620:4f:8000::', 48]];

/**
 * True only for ordinary, globally routable unicast addresses. Everything else (loopback, private, link-local,
 * unique-local, multicast, unspecified, documentation, 6to4, Teredo, NAT64, IPv4-compatible IPv6, unparseable text)
 * is "not public". IPv4 written inside IPv6 (::ffff:a.b.c.d) is judged as the IPv4 address.
 */
export function isGlobalUnicast(ip: string): boolean {
  let bytes: Uint8Array | undefined;
  try { bytes = ipBytes(ip); } catch { return false; }
  if (!bytes) return false;
  if (bytes.length === 4) return !V4_SPECIAL.some((r) => inRange(bytes!, r));
  if (bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 255 && bytes[11] === 255) return isGlobalUnicast(Array.from(bytes.slice(12)).join('.'));
  return inRange(bytes, V6_GLOBAL) && !V6_SPECIAL_INSIDE_GLOBAL.some((r) => inRange(bytes!, r));
}

/** True for addresses that must never be reached on behalf of a stranger. The opposite of isGlobalUnicast. */
export const isPrivateIp = (ip: string): boolean => !isGlobalUnicast(ip);

const cache = new Map<string, { at: number; ok: boolean }>();

/** Resolves a host name now and says whether every address it points to is public. */
export type Resolver = (host: string) => Promise<string[]>;

export async function hostIsPublic(host: string, resolver?: Resolver): Promise<boolean> {
  const bare = host.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (isIP(bare)) return !isPrivateIp(bare);
  if (bare === 'localhost' || bare.endsWith('.localhost') || bare.endsWith('.local') || bare.endsWith('.internal')) return false;
  const hit = resolver ? undefined : cache.get(bare);
  if (hit && Date.now() - hit.at < 30_000) return hit.ok;
  let ok = false;
  try {
    const all = resolver ? await resolver(bare) : (await lookupAsync(bare, { all: true })).map((a) => a.address);
    ok = all.length > 0 && all.every((a) => !isPrivateIp(a));
  } catch { ok = false; }
  if (!resolver) cache.set(bare, { at: Date.now(), ok });
  return ok;
}

/** The only way a link typed by a stranger becomes something RepoReel may open. Throws a plain-English reason otherwise. */
export async function assertPublicUrl(input: string, resolver?: Resolver): Promise<URL> {
  let url: URL;
  try { url = new URL(input.trim()); } catch { throw new Error(`"${input}" is not a valid link.`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http:// and https:// links can be used.');
  if (url.username || url.password) throw new Error('Links that contain a user name or password are not accepted.');
  if (!(await hostIsPublic(url.hostname, resolver))) throw new Error(`${url.hostname} is not a public website (it is a private or local address, or it does not exist), so RepoReel will not open it.`);
  return url;
}

/**
 * Follows redirects by hand, checking every hop, and returns the address the site really lives at
 * (so http://site becomes https://site). Throws if any hop is not public or the site does not answer.
 */
export async function finalUrl(input: string, fetcher: typeof fetch = guardedFetch as unknown as typeof fetch): Promise<URL> {
  let url = await assertPublicUrl(input);
  for (let hop = 0; hop < 6; hop++) {
    let res: Response;
    try {
      res = await fetcher(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'RepoReel (+https://github.com/dikshant-exe/reporeel)' } });
    } catch {
      throw new Error(`${url.host} did not answer. Check that the site is up and the link is right.`);
    }
    void res.body?.cancel().catch(() => {});
    const to = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && to) {
      url = await assertPublicUrl(new URL(to, url).href);
      continue;
    }
    if (!res.ok) throw new Error(`${url.href} answered ${res.status}, so there is nothing to record.`);
    return url;
  }
  throw new Error(`${input} redirects too many times.`);
}

/**
 * A DNS lookup for outgoing connections made by RepoReel itself. Every answer must be a public address, and the
 * connection then uses exactly the answers returned here: there is no second lookup to change between check and use.
 */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true }, (err, addresses: LookupAddress[]) => {
    if (err) return callback(err, '', 4);
    const bad = addresses.find((a) => !isGlobalUnicast(a.address));
    if (bad || addresses.length === 0) return callback(Object.assign(new Error(`${hostname} is not a public website`), { code: 'EBLOCKED' }), '', 4);
    if ((options as { all?: boolean }).all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};

/** A GET that checks the destination at connection time and returns only the status and headers (no body is read). */
export function guardedFetch(input: URL | string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const url = new URL(String(input));
    // Node does not look up an address that is already numeric, so numeric hosts are judged here.
    const literal = url.hostname.replace(/^\[|\]$/g, '');
    if (isIP(literal) && !isGlobalUnicast(literal)) return reject(Object.assign(new Error(`${literal} is not a public address`), { code: 'EBLOCKED' }));
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, { method: 'GET', headers: init.headers, lookup: guardedLookup, signal: init.signal }, (res) => {
      const headers = new Headers();
      for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
      const status = res.statusCode ?? 502;
      res.destroy();
      resolve(new Response(null, { status: status < 200 ? 502 : status, headers }));
    });
    req.on('error', reject);
    req.end();
  });
}
