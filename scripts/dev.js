/*
 * Servidor local: serve public/ e a API. Usa o Postgres de DATABASE_URL se existir;
 * senão, um Postgres em memória (PGlite) — os dados somem ao parar.
 *   npm run dev   →  http://localhost:3000
 */
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handle } from '../lib/router.js';
import { createPgDb, createPgliteDb, connectionStringFromEnv, migrate } from '../lib/db.js';
import { loadServerKeys, keyPasswordFromEnv } from '../lib/serverKeys.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const port = Number(process.env.PORT || 3000);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css' };
const vercel = JSON.parse(await readFile(path.join(root, '..', 'vercel.json'), 'utf8'));
const securityHeaders = vercel.headers[0].headers;

let db;
if (connectionStringFromEnv()) {
  db = createPgDb(connectionStringFromEnv());
  console.log('Usando o Postgres de DATABASE_URL');
} else {
  const { PGlite } = await import('@electric-sql/pglite');
  db = createPgliteDb(new PGlite());
  console.log('Usando Postgres em memória (PGlite): os dados somem ao parar.');
}
await migrate(db);
const ctx = { db, keys: await loadServerKeys(db, keyPasswordFromEnv()) };

http
  .createServer(async (req, res) => {
    for (const { key, value } of securityHeaders) {
      if (key !== 'Strict-Transport-Security') res.setHeader(key, value);
    }
    const { pathname } = new URL(req.url, 'http://local');
    if (pathname.startsWith('/api/')) return handle(req, res, async () => ctx);
    const file = path.normalize(path.join(root, pathname === '/' ? 'index.html' : pathname));
    if (!file.startsWith(root)) {
      res.statusCode = 403;
      return res.end();
    }
    try {
      const data = await readFile(file);
      res.setHeader('Content-Type', types[path.extname(file)] || 'application/octet-stream');
      res.end(data);
    } catch {
      res.statusCode = 404;
      res.end('Não encontrado');
    }
  })
  .listen(port, () => console.log('Amigo Secreto em http://localhost:' + port));
