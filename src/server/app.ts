import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { assertPublicUrl } from '../netguard.ts';
import { parseRepo } from '../repo.ts';
import { Db } from './db.ts';
import { engineRunner, Worker, type Runner } from './worker.ts';

export interface AppOptions {
  dataDir: string;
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
}

const FILES: Record<string, string> = {
  'reel.mp4': 'video/mp4', 'thumbnail.png': 'image/png', 'caption.txt': 'text/plain; charset=utf-8',
  'storyboard.json': 'application/json', 'story.txt': 'text/plain; charset=utf-8',
  'captions.srt': 'application/x-subrip', 'captions.vtt': 'text/vtt',
};
const PAGES: Record<string, string> = { '/': 'index.html', '/job': 'job.html', '/history': 'history.html', '/docs': 'docs.html', '/terms': 'terms.html', '/privacy': 'privacy.html' };
const STATIC: Record<string, string> = { '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.xml': 'application/xml' };
const SECURITY = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

export function createApp(opts: AppOptions): { server: Server; db: Db; worker: Worker; close(): Promise<void>; sweep(): Promise<number> } {
  const db = new Db(join(opts.dataDir, 'reporeel.sqlite'));
  const worker = new Worker(db, opts.dataDir, opts.runner ?? engineRunner);
  const webDir = opts.webDir ?? join(import.meta.dirname, '..', '..', 'web');
  const perHour = opts.perHour ?? 5;
  const maxWaiting = opts.maxWaiting ?? 20;
  const retention = (opts.retentionHours ?? 24) * 3600_000;
  const salt = randomBytes(16).toString('hex');
  db.recover(2);

  const who = (req: IncomingMessage): string => {
    const forwarded = opts.trustProxy ? String(req.headers['x-forwarded-for'] ?? '').split(',').pop()?.trim() : '';
    return createHash('sha256').update(salt + (forwarded || req.socket.remoteAddress || '')).digest('hex').slice(0, 24);
  };
  const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json', extra: Record<string, string> = {}) => {
    res.writeHead(status, { ...SECURITY, 'content-type': type, 'cache-control': 'no-store', ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };
  const json = (res: ServerResponse, status: number, body: unknown) => send(res, status, body);
  const readBody = (req: IncomingMessage) => new Promise<string>((resolve, reject) => {
    let size = 0; const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > 4096) { reject(new Error('too big')); req.destroy(); } else parts.push(c); });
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

      if (path === '/api/jobs' && req.method === 'POST') {
        let link = '';
        let style = '';
        let music = '';
        try {
          const body = JSON.parse(await readBody(req)) as { link?: unknown; style?: unknown; music?: unknown };
          link = String(body.link ?? '').trim();
          style = body.style === undefined || body.style === '' ? '' : String(body.style);
          music = body.music === undefined || body.music === '' ? '' : String(body.music);
        } catch { return json(res, 400, { error: 'Send a link.' }); }
        if (style && !['cinematic', 'clean', 'minimal'].includes(style)) return json(res, 400, { error: 'Style must be cinematic, clean or minimal.' });
        if (music && !['calm', 'upbeat', 'off'].includes(music)) return json(res, 400, { error: 'Music must be calm, upbeat or off.' });
        if (!link || link.length > 300) return json(res, 400, { error: 'Paste a GitHub repository link or a website link.' });
        if (!parseRepo(link)) {
          try { if (!opts.allowLocalLinks) await assertPublicUrl(link); } catch (e) { return json(res, 400, { error: (e as Error).message }); }
        }
        const owner = who(req);
        if (db.countSince(owner, Date.now() - 3600_000) >= perHour) return json(res, 429, { error: `You can make ${perHour} videos an hour. Try again later.` });
        if (db.waiting() >= maxWaiting) return json(res, 503, { error: 'RepoReel is busy right now. Try again in a few minutes.' });
        const id = randomBytes(12).toString('base64url');
        db.add({ id, link, owner, options: JSON.stringify({ ...(style ? { style } : {}), ...(music ? { music } : {}) }) });
        worker.poke();
        return json(res, 202, view(id));
      }
      const jobMatch = /^\/api\/jobs\/([\w-]{10,30})(?:\/files\/([\w.]+))?$/.exec(path);
      if (jobMatch && req.method === 'GET') {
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
        if (j.status === 'running') return json(res, 409, { error: 'It is still being made. Delete it when it finishes.' });
        await rm(worker.jobDir(j.id), { recursive: true, force: true });
        db.remove(j.id);
        return json(res, 200, { deleted: true });
      }
      if (path === '/api/health') return json(res, 200, { ok: true, waiting: db.waiting() });
      if (path.startsWith('/api/')) return json(res, 404, { error: 'not found' });

      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', 'text/plain');
      const page = PAGES[path];
      if (page) return send(res, 200, await readFile(join(webDir, page)), 'text/html; charset=utf-8', { 'cache-control': 'public, max-age=300' });
      const ext = extname(path);
      if (STATIC[ext] && /^\/[\w.-]+$/.test(path)) {
        try { return send(res, 200, await readFile(join(webDir, path)), STATIC[ext]!, { 'cache-control': 'public, max-age=300' }); } catch { /* falls through to the 404 page */ }
      }
      return send(res, 404, await readFile(join(webDir, '404.html')), 'text/html; charset=utf-8');
    } catch (error) {
      console.error('request failed:', (error as Error).message);
      if (!res.headersSent) json(res, 500, { error: 'Something went wrong on our side.' });
      else res.end();
    }
  });

  /** Deletes finished jobs and their files after the retention time. */
  async function sweep(): Promise<number> {
    const old = db.expired(Date.now() - retention);
    for (const j of old) { await rm(worker.jobDir(j.id), { recursive: true, force: true }); db.remove(j.id); }
    return old.length;
  }
  const timer = setInterval(() => void sweep().catch(() => {}), 3600_000);
  timer.unref();
  worker.start();

  return {
    server, db, worker, sweep,
    async close() {
      clearInterval(timer);
      await worker.stop();
      await new Promise<void>((r) => server.close(() => r()));
      server.closeAllConnections?.();
      db.close();
    },
  };
}
