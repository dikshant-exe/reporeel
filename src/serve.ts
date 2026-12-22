import { createServer, type Server } from 'node:http';
import { extname } from 'node:path';
import { readInside } from './fsguard.ts';
import { allowLocalOrigin, forgetLocalOrigin } from './egress.ts';

const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json', '.txt': 'text/plain', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.map': 'application/json' };

/**
 * Serves a folder on 127.0.0.1 and nothing outside it: no symbolic links, no traversal, no odd encodings.
 * Used for static sites found in repositories, demos and tests. Only GET and HEAD are answered.
 */
export async function serve(dir: string, port = 0): Promise<{ url: string; origin: string; server: Server }> {
  const server = createServer(async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();
    const raw = (req.url ?? '/').split('?')[0]!.split('#')[0]!;
    const body = await readInside(dir, raw);
    if (!body) return void res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
    const path = raw.endsWith('/') ? `${raw}index.html` : raw;
    res.writeHead(200, { 'content-type': TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' }).end(req.method === 'HEAD' ? undefined : body);
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  const address = server.address();
  const actual = typeof address === 'object' && address ? address.port : port;
  const origin = `http://127.0.0.1:${actual}`;
  server.on('close', () => forgetLocalOrigin(origin));
  allowLocalOrigin(origin); // the browser may reach exactly this host and port on loopback, nothing else
  return { url: `${origin}/`, origin, server };
}
