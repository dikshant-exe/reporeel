import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, readdirSync, rmSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { checkLogo } from '../brand.ts';
import { extname, join } from 'node:path';
import { assertPublicUrl } from '../netguard.ts';
import { parseRepo } from '../repo.ts';
import { Db } from './db.ts';
import { makeEngineRunner, Worker, type Runner } from './worker.ts';
import { checkEmail, checkPassword, DUMMY_HASH, hashPassword, sessionToken, tokenHash, verifyPassword } from './auth.ts';
import { Limiter } from './limits.ts';
import { VOICE_IDS } from '../voice.ts';
import { log } from './log.ts';

export interface AppOptions {
  dataDir: string;
  /** The public address of the site, like https://reporeel.example. Turns on canonical links, a sitemap and structured data. */
  publicUrl?: string;
  webDir?: string;
  runner?: Runner;
  /** Videos a person may ask for per hour. */
  perHour?: number;
  /** Jobs that may wait or run at once, for everyone together. */
  maxWaiting?: number;
  retentionHours?: number;
  trustProxy?: boolean;
  /** Skip the public-address check for links (tests only). */
  allowLocalLinks?: boolean;
  /** Signed-in people may make more videos an hour. */
  perHourSignedIn?: number;
  /** Requests of any kind one visitor may make a minute. */
  perMinute?: number;
  /** Minutes a job folder with no database row is kept before the sweep removes it (an upload may still be waiting for its row). Default 60. */
  orphanGraceMinutes?: number;
  /** Secret for /api/metrics. Without it the endpoint is off. */
  metricsToken?: string;
  /** Send cookies only over https (set when the site is served over https). */
  secureCookies?: boolean;
  /** Take a database backup every this many hours (0 = never). */
  backupEveryHours?: number;
}

const FILES: Record<string, string> = {
  'reel.mp4': 'video/mp4', 'thumbnail.png': 'image/png', 'caption.txt': 'text/plain; charset=utf-8',
  'storyboard.json': 'application/json', 'story.txt': 'text/plain; charset=utf-8',
  'captions.srt': 'application/x-subrip', 'captions.vtt': 'text/vtt', 'narration.wav': 'audio/wav',
};
const PAGES: Record<string, string> = { '/': 'index.html', '/job': 'job.html', '/history': 'history.html', '/docs': 'docs.html', '/terms': 'terms.html', '/privacy': 'privacy.html', '/account': 'account.html' };
const STATIC: Record<string, string> = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.xml': 'application/xml' };
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

function keepNewest(dir: string, keep: number): void {
  const all = readdirSync(dir).filter((f) => f.endsWith('.sqlite')).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(dir, old));
}

/** True only when an Origin header names exactly this server. "null", empty, or unparseable values are not the same origin. */
export function sameOrigin(origin: string, host: string | undefined): boolean {
  try {
    const u = new URL(origin);
    return (u.protocol === 'http:' || u.protocol === 'https:') && !!host && u.host === host;
  } catch { return false; }
}

export function createApp(opts: AppOptions): { server: Server; db: Db; worker: Worker; close(): Promise<void>; sweep(): Promise<number> } {
  const db = new Db(join(opts.dataDir, 'reporeel.sqlite'));
  const worker = new Worker(db, opts.dataDir, opts.runner ?? makeEngineRunner(!!opts.allowLocalLinks));
  const webDir = opts.webDir ?? join(import.meta.dirname, '..', '..', 'web');
  const perHour = opts.perHour ?? 5;
  const maxWaiting = opts.maxWaiting ?? 20;
  const retention = (opts.retentionHours ?? 24) * 3600_000;
  const base = opts.publicUrl && /^https?:\/\/[\w.-]+(:\d+)?$/.test(opts.publicUrl) ? opts.publicUrl : '';
  const salt = randomBytes(16).toString('hex');
  const perHourSignedIn = opts.perHourSignedIn ?? 15;
  const requests = new Limiter(opts.perMinute ?? 300, 60_000);
  const logins = new Limiter(8, 15 * 60_000);
  const signups = new Limiter(5, 3600_000);
  const started = Date.now();
  const counters = { requests: 0, jobsCreated: 0, rejected429: 0, errors500: 0 };
  const recovered = db.recover(2);
  if (recovered) log('jobs_recovered', { count: recovered });

  const who = (req: IncomingMessage): string => {
    const forwarded = opts.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : '';
    return createHash('sha256').update(salt + (forwarded || req.socket.remoteAddress || '')).digest('hex').slice(0, 24);
  };
  const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json', extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...SECURITY, 'content-type': type, 'cache-control': 'no-store', ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const json = (res: ServerResponse, status: number, body: unknown) => send(res, status, body);
  const cookieOf = (req: IncomingMessage, name: string): string | undefined => {
    for (const part of String(req.headers.cookie ?? '').split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === name) return v.join('=');
    }
    return undefined;
  };
  const secure = (req: IncomingMessage) => opts.secureCookies ?? (opts.trustProxy && req.headers['x-forwarded-proto'] === 'https');
  const currentUser = (req: IncomingMessage) => {
    const token = cookieOf(req, 'rr_session');
    const id = token ? db.sessionUser(tokenHash(token)) : undefined;
    return id ? db.user(id) : undefined;
  };
  const setSession = (req: IncomingMessage, res: ServerResponse, userId: string) => {
    const token = sessionToken();
    db.addSession(tokenHash(token), userId, 30 * 86400_000);
    return `rr_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 86400}${secure(req) ? '; Secure' : ''}`;
  };
  const clearCookie = (req: IncomingMessage) => `rr_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure(req) ? '; Secure' : ''}`;
  const sameToken = (a: string, b: string) => a.length > 0 && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const readBody = (req: IncomingMessage, max = 4096) => new Promise<string>((resolve, reject) => {
    let size = 0; const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > max) { reject(new Error('too big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts).toString()));
    req.on('error', reject);
  });
  const view = (id: string) => {
    const j = db.get(id);
    if (!j) return undefined;
    return {
      id: j.id, link: j.link, status: j.status, stage: j.stage, detail: j.detail, error: j.error, position: db.position(id),
      created: j.created, finished: j.finished, story: j.story ? j.story.split('\n').filter(Boolean) : [],
      files: j.status === 'done' ? Object.keys(FILES).map((f) => `/api/jobs/${j.id}/files/${f}`) : [],
    };
  };

  /** Pages and assets: cached for 5 minutes, and answered with 304 when the browser already has the same bytes. */
  function cached(req: IncomingMessage, res: ServerResponse, body: Buffer, type: string) {
    const etag = `"${createHash('sha1').update(body).digest('base64url')}"`;
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, { ...SECURITY, etag, 'cache-control': 'public, max-age=300' }); return res.end(); }
    return send(res, 200, body, type, { 'cache-control': 'public, max-age=300', etag });
  }

  async function file(req: IncomingMessage, res: ServerResponse, path: string, type: string, cache = 'no-store') {
    let size: number;
    try { size = (await stat(path)).size; } catch { return json(res, 404, { error: 'not found' }); }
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start > end || start >= size) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
      res.writeHead(206, { ...SECURITY, 'content-type': type, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes', 'content-length': String(end - start + 1), 'cache-control': cache });
      return createReadStream(path, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...SECURITY, 'content-type': type, 'content-length': String(size), 'accept-ranges': 'bytes', 'cache-control': cache });
    createReadStream(path).pipe(res);
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname.replace(/\/+$/, '') || '/';
      counters.requests++;
      if (!requests.take(who(req))) { counters.rejected429++; return json(res, 429, { error: 'Too many requests. Slow down for a minute.' }); }
      // A browser sends Origin on cross-site writes. If it names another site, the request did not come from our pages.
      // "Origin: null" (sandboxed frames, some redirects, local files) and anything that is not a web address are refused on purpose.
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers.origin !== undefined && !sameOrigin(String(req.headers.origin), req.headers.host)) {
        return json(res, 403, { error: 'This request came from another website and was refused.' });
      }
      if (path.startsWith('/api/') && req.method !== 'GET') res.on('finish', () => log('api', { method: req.method, path: path.replace(/[\w-]{16,}/g, ':id'), status: res.statusCode, who: who(req).slice(0, 8) }));

      if (path === '/api/register' && req.method === 'POST') {
        if (!signups.take(who(req))) return json(res, 429, { error: 'Too many sign-ups from here. Try again later.' });
        let b: { email?: unknown; password?: unknown };
        try { b = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'Send an email and a password.' }); }
        const email = checkEmail(b.email);
        if (!email) return json(res, 400, { error: 'Enter a valid email address.' });
        const bad = checkPassword(b.password);
        if (bad) return json(res, 400, { error: bad });
        // The answer is the same whether or not the email already has an account, and nobody is signed in by registering: the
        // person signs in next (the website does it for them). The scrypt work is done either way so the timing does not differ.
        const hash = await hashPassword(b.password as string);
        if (!db.userByEmail(email)) {
          try { db.addUser({ id: randomBytes(12).toString('base64url'), email, hash }); log('user_created'); } catch { /* the same email registered at the same moment: same answer */ }
        }
        return json(res, 201, { email, next: 'signin' });
      }
      if (path === '/api/login' && req.method === 'POST') {
        let b: { email?: unknown; password?: unknown };
        try { b = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'Send an email and a password.' }); }
        const email = checkEmail(b.email) ?? '';
        if (!logins.take(`ip:${who(req)}`) || !logins.take(`email:${email}`)) return json(res, 429, { error: 'Too many sign-in attempts. Wait 15 minutes and try again.' });
        const user = email ? db.userByEmail(email) : undefined;
        const ok = await verifyPassword(typeof b.password === 'string' ? b.password.slice(0, 200) : '', user?.hash ?? DUMMY_HASH);
        if (!user || !ok) return json(res, 401, { error: 'Wrong email or password.' });
        return send(res, 200, { email: user.email }, 'application/json', { 'set-cookie': setSession(req, res, user.id) });
      }
      if (path === '/api/logout' && req.method === 'POST') {
        const token = cookieOf(req, 'rr_session');
        if (token) db.endSession(tokenHash(token));
        return send(res, 200, { ok: true }, 'application/json', { 'set-cookie': clearCookie(req) });
      }
      if (path === '/api/me' && req.method === 'GET') {
        const u = currentUser(req);
        return json(res, 200, u ? { email: u.email, created: u.created } : { email: null });
      }
      if (path === '/api/me' && req.method === 'DELETE') {
        const u = currentUser(req);
        if (!u) return json(res, 401, { error: 'Sign in first.' });
        let b: { password?: unknown } = {};
        try { b = JSON.parse(await readBody(req)); } catch { /* handled below */ }
        const full = db.userByEmail(u.email)!;
        if (!logins.take(`ip:${who(req)}`) || !(await verifyPassword(typeof b.password === 'string' ? b.password.slice(0, 200) : '', full.hash))) return json(res, 403, { error: 'Enter your password to delete your account.' });
        if (!(await deleteAccount(u.id))) return json(res, 503, { error: 'Your video is still being stopped. Your account is locked and will finish deleting; try again in a minute.' });
        log('user_deleted');
        return send(res, 200, { deleted: true }, 'application/json', { 'set-cookie': clearCookie(req) });
      }
      if (path === '/api/my/jobs' && req.method === 'GET') {
        const u = currentUser(req);
        if (!u) return json(res, 401, { error: 'Sign in first.' });
        return json(res, 200, { jobs: db.jobsOfUser(u.id).map((j) => ({ id: j.id, link: j.link, status: j.status, created: j.created })) });
      }
      if (path === '/api/metrics') {
        const token = String(req.headers.authorization ?? '').replace(/^Bearer /, '');
        if (!opts.metricsToken || !sameToken(token, opts.metricsToken)) return json(res, 404, { error: 'not found' });
        return json(res, 200, { uptimeSeconds: Math.round((Date.now() - started) / 1000), ...counters, ...db.stats(), schema: db.version() });
      }

      if (path === '/api/jobs' && req.method === 'POST') {
        let link = '';
        let style = '';
        let music = '';
        let voice = '';
        let format = '';
        let resolution = '';
        let length = '';
        let accent = '';
        let title = '';
        let cta = '';
        let logoData = '';
        try {
          const body = JSON.parse(await readBody(req, 700_000)) as { logo?: unknown; link?: unknown; style?: unknown; music?: unknown; voice?: unknown; format?: unknown; resolution?: unknown; length?: unknown; accent?: unknown; title?: unknown; cta?: unknown };
          const opt = (v: unknown) => (v === undefined || v === null ? '' : String(v).trim());
          logoData = opt(body.logo); length = opt(body.length); accent = opt(body.accent); title = opt(body.title); cta = opt(body.cta);
          format = body.format === undefined || body.format === '' ? '' : String(body.format);
          resolution = body.resolution === undefined || body.resolution === '' ? '' : String(body.resolution);
          voice = body.voice === undefined || body.voice === '' ? '' : String(body.voice);
          link = String(body.link ?? '').trim();
          style = body.style === undefined || body.style === '' ? '' : String(body.style);
          music = body.music === undefined || body.music === '' ? '' : String(body.music);
        } catch { return json(res, 400, { error: 'Send a link.' }); }
        if (style && !['cinematic', 'clean', 'minimal'].includes(style)) return json(res, 400, { error: 'Style must be cinematic, clean or minimal.' });
        if (music && !['calm', 'upbeat', 'off'].includes(music)) return json(res, 400, { error: 'Music must be calm, upbeat or off.' });
        if (format && !['portrait', 'square', 'landscape'].includes(format)) return json(res, 400, { error: 'Format must be portrait, square or landscape.' });
        if (resolution && !['720', '1080'].includes(resolution)) return json(res, 400, { error: 'Resolution must be 720 or 1080.' });
        if (length && !['short', 'standard'].includes(length)) return json(res, 400, { error: 'Length must be short or standard.' });
        if (accent && !/^#[0-9a-f]{6}$/i.test(accent)) return json(res, 400, { error: 'Brand colour must look like #7c5cff.' });
        for (const [name, v] of [['Title', title], ['End text', cta]] as const) {
          if (v && !/^[\p{L}\p{N}][\p{L}\p{N} .,!?:'&+-]{0,39}$/u.test(v)) return json(res, 400, { error: `${name} must be 1 to 40 letters, numbers or basic punctuation, and cannot start with a symbol.` });
        }
        let logoBytes: Buffer | undefined;
        if (logoData) {
          if (!/^[A-Za-z0-9+/=]+$/.test(logoData) || logoData.length > 600_000) return json(res, 400, { error: 'The logo must be a PNG or JPEG under 400 KB.' });
          logoBytes = Buffer.from(logoData, 'base64');
          if (logoBytes.length > 400_000) return json(res, 400, { error: 'The logo must be a PNG or JPEG under 400 KB.' });
        }
        if (voice && !VOICE_IDS.includes(voice)) return json(res, 400, { error: `Voice must be one of: ${VOICE_IDS.join(', ')}.` });
        if (voice && music === 'off') return json(res, 400, { error: 'Narration needs the audio track, so it cannot be combined with silent.' });
        if (!link || link.length > 300) return json(res, 400, { error: 'Paste a GitHub repository link or a website link.' });
        if (!parseRepo(link)) {
          try { if (!opts.allowLocalLinks) await assertPublicUrl(link); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
        }
        const owner = who(req);
        const account = currentUser(req);
        const quota = account ? perHourSignedIn : perHour;
        const made = account ? db.countSinceUser(account.id, Date.now() - 3600_000) : db.countSince(owner, Date.now() - 3600_000);
        if (made >= quota) { counters.rejected429++; return json(res, 429, { error: `You can make ${quota} videos an hour${account ? '' : ' (more if you sign in)'}. Try again later.` }); }
        if (db.waiting() >= maxWaiting) return json(res, 503, { error: 'RepoReel is busy right now. Try again in a few minutes.' });
        const id = randomBytes(12).toString('base64url');
        const deleteToken = randomBytes(18).toString('base64url');
        let logoKind = '';
        if (logoBytes) {
          const dir = worker.jobDir(id);
          await mkdir(dir, { recursive: true });
          const tmp = join(dir, 'logo-upload');
          await writeFile(tmp, logoBytes);
          try { logoKind = await checkLogo(tmp); } catch (e) { await rm(dir, { recursive: true, force: true }); return json(res, 400, { error: (e as Error).message }); }
          await rename(tmp, join(dir, `logo-input.${logoKind}`));
        }
        const added = db.add({ id, link, owner, userId: account?.id, deleteToken, options: JSON.stringify({ ...(style ? { style } : {}), ...(music ? { music } : {}), ...(voice ? { voice } : {}), ...(format ? { format } : {}), ...(resolution ? { resolution } : {}), ...(length ? { length } : {}), ...(accent ? { accent } : {}), ...(title ? { title } : {}), ...(cta ? { cta } : {}), ...(logoKind ? { logo: logoKind } : {}) }) });
        if (!added) { await rm(worker.jobDir(id), { recursive: true, force: true }); return json(res, 401, { error: 'Sign in first.' }); }
        worker.poke();
        counters.jobsCreated++;
        log('job_created', { id, signedIn: !!account });
        return json(res, 202, { ...view(id), deleteToken });
      }
      const jobMatch = /^\/api\/jobs\/([\w-]{10,30})(?:\/files\/([\w.]+))?$/.exec(path);
      if (jobMatch && (req.method === 'GET' || req.method === 'HEAD')) {
        const [, id, name] = jobMatch;
        const v = view(id!);
        if (!v) return json(res, 404, { error: 'No such job. It may have been deleted after 24 hours.' });
        if (!name) return json(res, 200, v);
        const type = FILES[name];
        if (!type || v.status !== 'done') return json(res, 404, { error: 'No such file.' });
        return file(req, res, join(worker.jobDir(id!), name), type);
      }
      if (jobMatch && !jobMatch[2] && req.method === 'DELETE') {
        const j = db.get(jobMatch[1]!);
        if (!j) return json(res, 404, { error: 'No such job.' });
        const account = currentUser(req);
        const allowed = (account && j.user_id === account.id) || sameToken(String(req.headers['x-delete-token'] ?? ''), j.delete_token);
        if (!allowed) return json(res, 403, { error: 'Only the person who made this video can delete it.' });
        if (j.status === 'running') return json(res, 409, { error: 'It is still being made. Delete it when it finishes.' });
        await rm(worker.jobDir(j.id), { recursive: true, force: true });
        db.remove(j.id);
        log('job_deleted', { id: j.id });
        return json(res, 200, { deleted: true });
      }
      if (path === '/api/health') return json(res, 200, { ok: true, waiting: db.waiting(), schema: db.version() });
      if (path.startsWith('/api/')) return json(res, 404, { error: 'not found' });

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
      if (base && path === '/sitemap.xml') {
        const urls = ['/', '/docs', '/terms', '/privacy'].map((p) => `<url><loc>${base}${p === '/' ? '' : p}</loc></url>`).join('');
        return send(res, 200, `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, 'application/xml');
      }
      if (base && path === '/robots.txt') return send(res, 200, `${await readFile(join(webDir, 'robots.txt'), 'utf8')}Sitemap: ${base}/sitemap.xml\n`, 'text/plain; charset=utf-8');
      const page = PAGES[path];
      if (page && base && ['/', '/docs', '/terms', '/privacy'].includes(path)) {
        const ld = path === '/' ? `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebApplication', name: 'RepoReel', url: base, applicationCategory: 'MultimediaApplication', operatingSystem: 'Any', description: 'Turns a GitHub repository or a live website into a short video of the real project working.', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } }).replace(/</g, '\\u003c')}</script>` : '';
        const html = (await readFile(join(webDir, page), 'utf8')).replace('</head>', `<link rel="canonical" href="${base}${path === '/' ? '' : path}">${ld}</head>`);
        return cached(req, res, Buffer.from(html), 'text/html; charset=utf-8');
      }
      if (page) return cached(req, res, await readFile(join(webDir, page)), 'text/html; charset=utf-8');
      const ext = extname(path);
      if (STATIC[ext] && /^\/[\w.-]+$/.test(path)) {
        try { return cached(req, res, await readFile(join(webDir, path)), STATIC[ext]!); } catch { /* falls through to the 404 page */ }
      }
      return send(res, 404, await readFile(join(webDir, '404.html')), 'text/html; charset=utf-8');
    } catch (error) {
      counters.errors500++;
      log('error', { message: (error as Error).message.slice(0, 200), stack: String((error as Error).stack ?? '').split('\n').slice(1, 3).join(' | ') });
      if (!res.headersSent) json(res, 500, { error: 'Something went wrong on our side.' });
      else res.end();
    }
  });

  /**
   * Deletes an account in an order that cannot leave a video behind:
   *  1. mark it deleting (no sign-in, no new jobs, queued jobs cancelled, the worker will not claim its jobs);
   *  2. stop its running job: the engine and its browser (whole process group), bounded wait, then SIGKILL;
   *  3. only when they are gone, delete the job folders and the database rows.
   * If step 2 cannot be confirmed, nothing is deleted and false is returned; the mark stays, so it is finished on the next try or at startup.
   */
  async function deleteAccount(userId: string): Promise<boolean> {
    const { jobs } = db.beginDeleteUser(userId);
    if (!(await worker.stopJobsOf(userId))) { log('user_delete_waiting', { reason: 'engine did not stop in time' }); return false; }
    for (const id of jobs) await rm(worker.jobDir(id), { recursive: true, force: true });
    db.deleteUser(userId);
    return true;
  }
  /** Finishes deletions that were interrupted (a restart half way). Runs once at startup, after leftover engines are stopped. */
  async function finishPendingDeletions(): Promise<number> {
    let n = 0;
    for (const id of db.usersBeingDeleted()) if (await deleteAccount(id)) n++;
    return n;
  }

  const orphanGrace = (opts.orphanGraceMinutes ?? 60) * 60_000;
  /** Deletes finished jobs and their files after the retention time, and folders that no job row owns any more. */
  async function sweep(): Promise<number> {
    const old = db.expired(Date.now() - retention);
    for (const j of old) { await rm(worker.jobDir(j.id), { recursive: true, force: true }); db.remove(j.id); }
    const orphans = await worker.sweepOrphans(orphanGrace);
    if (orphans) log('orphans_removed', { count: orphans });
    return old.length;
  }
  const timer = setInterval(() => void sweep().catch(() => {}), 3600_000);
  timer.unref();
  const every = opts.backupEveryHours ?? 24;
  const backupTimer = every > 0 ? setInterval(() => { try { db.backup(join(opts.dataDir, 'backups', `reporeel-${Date.now()}.sqlite`)); keepNewest(join(opts.dataDir, 'backups'), 7); log('backup_done'); } catch (e) { log('backup_failed', { message: (e as Error).message }); } }, every * 3600_000) : undefined;
  backupTimer?.unref();
  worker.start();
  void worker.reapLeftovers().then(finishPendingDeletions).then(() => sweep()).catch(() => {});

  return {
    server, db, worker, sweep,
    async close() {
      clearInterval(timer);
      if (backupTimer) clearInterval(backupTimer);
      await worker.stop();
      await new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections?.();
      db.close();
    },
  };
}
