import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/** True for addresses that must never be reached on behalf of a stranger: loopback, private, link-local, cloud metadata, etc. */
export function isPrivateIp(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s); // IPv4 written inside IPv6
    if (mapped) return isPrivateIp(mapped[1]!);
    const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(s);
    if (hex) { const n = (parseInt(hex[1]!, 16) << 16) | parseInt(hex[2]!, 16); return isPrivateIp([n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255].join('.')); }
    return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('ff') || s.startsWith('64:ff9b') || s.startsWith('2001:db8');
  }
  return true; // not an address at all: refuse
}

const cache = new Map<string, { at: number; ok: boolean }>();

/** Resolves a host name now and says whether every address it points to is public. */
export async function hostIsPublic(host: string): Promise<boolean> {
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) return !isPrivateIp(bare);
  if (bare === 'localhost' || bare.endsWith('.localhost') || bare.endsWith('.local') || bare.endsWith('.internal')) return false;
  const hit = cache.get(bare);
  if (hit && Date.now() - hit.at < 30_000) return hit.ok;
  let ok = false;
  try {
    const all = await lookup(bare, { all: true });
    ok = all.length > 0 && all.every((a) => !isPrivateIp(a.address));
  } catch { ok = false; }
  cache.set(bare, { at: Date.now(), ok });
  return ok;
}

/** The only way a link typed by a stranger becomes something RepoReel may open. Throws a plain-English reason otherwise. */
export async function assertPublicUrl(input: string): Promise<URL> {
  let url: URL;
  try { url = new URL(input.trim()); } catch { throw new Error(`"${input}" is not a valid link.`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http:// and https:// links can be used.');
  if (url.username || url.password) throw new Error('Links that contain a user name or password are not accepted.');
  if (!(await hostIsPublic(url.hostname))) throw new Error(`${url.hostname} is not a public website (it is a private or local address, or it does not exist), so RepoReel will not open it.`);
  return url;
}

/**
 * Follows redirects by hand, checking every hop, and returns the address the site really lives at
 * (so http://site becomes https://site). Throws if any hop is not public or the site does not answer.
 */
export async function finalUrl(input: string, fetcher: typeof fetch = fetch): Promise<URL> {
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
