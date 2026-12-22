#!/usr/bin/env node
import { createServer } from 'node:http';
import { realpathSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ApiError } from './lib/upstream.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' wss://ws-feed.exchange.coinbase.com; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; form-action 'self'";

export async function loadRoutes() {
  const map = new Map(),
    dir = join(ROOT, 'server/routes');
  for (const f of (await readdir(dir)).filter((n) => n.endsWith('.js')).sort()) {
    try {
      for (const r of (await import(pathToFileURL(join(dir, f)))).default) map.set(r.path, r.handler);
    } catch (e) {
      console.error(`Route file ${f} did not load:`, e);
    }
  }
  return map;
}

export async function createApp() {
  const routes = await loadRoutes();
  return createServer(async (req, res) => {
    const head = {
      'content-security-policy': CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'cache-control': 'no-store',
    };
    const json = (status, body) => {
      res.writeHead(status, { ...head, 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(body));
    };
    try {
      // Local only: a web page you visit must not be able to read this server through DNS tricks.
      if (!/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? ''))
        return json(403, { error: { message: 'Local access only', code: 'host' } });
      if (req.headers['sec-fetch-site'] === 'cross-site')
        return json(403, { error: { message: 'Local access only', code: 'origin' } });
      if (req.method !== 'GET' && req.method !== 'HEAD')
        return json(405, { error: { message: 'Read only', code: 'method' } });
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) {
        const handler = routes.get(url.pathname);
        if (!handler) return json(404, { error: { message: 'No such endpoint', code: 'route' } });
        return json(200, await handler({ query: Object.fromEntries(url.searchParams) }));
      }
      const rel = normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, '') || 'index.html';
      const file = join(PUBLIC, rel);
      if (!file.startsWith(PUBLIC + sep)) return json(404, { error: { message: 'Not found' } });
      const body = await readFile(file).catch(() => null);
      if (!body) return json(404, { error: { message: 'Not found', code: 'file' } });
      res.writeHead(200, { ...head, 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
      res.end(body);
    } catch (e) {
      if (e instanceof ApiError) return json(e.status, { error: { message: e.message, code: e.code } });
      if (e instanceof URIError) return json(400, { error: { message: 'Bad address', code: 'url' } });
      console.error(req.url, e);
      json(500, {
        error: {
          message: 'Something broke on the Tidewire server. The terminal window has details.',
          code: 'internal',
        },
      });
    }
  });
}

// npx starts this file through a link, so compare real paths.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const port = Number(process.env.PORT) || 4173;
  const server = await createApp();
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is busy. Try PORT=${port + 1} npm start` : e);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => console.log(`Tidewire is running at http://localhost:${port}`));
}
