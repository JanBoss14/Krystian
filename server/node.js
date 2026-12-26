import http from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { openDb } from './db-node.js';
import { setZone } from './time.js';
import { newToken } from './auth.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

function loadStatic() {
  const files = new Map();
  for (const f of readdirSync(PUBLIC, { recursive: true, withFileTypes: true })) {
    if (!f.isFile() || f.name === '_headers') continue;
    const path = join(f.parentPath, f.name);
    files.set('/' + path.slice(PUBLIC.length).replaceAll('\\', '/'), { body: readFileSync(path), type: TYPES[extname(f.name)] || 'application/octet-stream' });
  }
  files.set('/', files.get('/index.html'));
  return files;
}
// Te same nagłówki bezpieczeństwa, których Cloudflare używa z pliku _headers.
const SECURITY = [...readFileSync(PUBLIC + '_headers', 'utf8').matchAll(/^ +([\w-]+): (.+)$/gm)].map(m => [m[1], m[2].trim()]);

export async function createServer({ dbFile, setupCode = newToken().slice(0, 16), trustProxy = false, secureCookie = false, timeZone, ...options }) {
  setZone(timeZone);
  const db = openDb(dbFile), files = loadStatic();
  const app = await createApp({ db, setupCode, ...options });
  const timer = setInterval(app.cleanup, 3_600_000);
  timer.unref();

  async function handle(req, res) {
    for (const [k, v] of SECURITY) res.setHeader(k, v);
    const url = new URL(req.url, 'http://x'), h = req.headers;
    if (url.pathname.startsWith('/api/')) {
      const forwarded = trustProxy ? String(h['x-forwarded-for'] || '').split(',').at(-1).trim() : '';
      const r = await app.api({
        method: req.method, path: url.pathname, query: url.searchParams, cookie: h.cookie, site: h['sec-fetch-site'], type: h['content-type'] || '', body: () => req,
        ip: (forwarded || req.socket.remoteAddress || '').replace(/^::ffff:/, ''), ua: h['user-agent'] || '',
        secure: secureCookie || (trustProxy && h['x-forwarded-proto'] === 'https'),
      });
      res.writeHead(r.status, r.headers);
      return res.end(r.body);
    }
    const f = files.get(url.pathname);
    if (!f || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Nie ma takiej strony.'); }
    res.writeHead(200, { 'Content-Type': f.type, 'Cache-Control': f.type === 'font/woff2' ? 'public, max-age=2592000' : 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : f.body);
  }

  const server = http.createServer((req, res) => handle(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(400);
    res.end();
  }));
  return { server, db, setupCode: app.needsSetup ? setupCode : null, close() { clearInterval(timer); server.close(); db.close(); } };
}
