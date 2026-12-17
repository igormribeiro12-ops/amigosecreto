/*
 * Função da Vercel. Todas as rotas /api/* chegam aqui (veja "rewrites" em vercel.json).
 */
import { handle } from '../lib/router.js';
import { createPgDb, connectionStringFromEnv, migrate } from '../lib/db.js';
import { loadServerKeys, keyPasswordFromEnv } from '../lib/serverKeys.js';

let ctxPromise = null;

function configError(message) {
  const e = new Error(message);
  e.publicMessage = message + ' Veja o README.';
  return e;
}

async function init() {
  const url = connectionStringFromEnv();
  if (!url) throw configError('Banco de dados não configurado (DATABASE_URL).');
  let password;
  try {
    password = keyPasswordFromEnv();
  } catch (e) {
    throw configError(e.message);
  }
  const db = createPgDb(url);
  await migrate(db);
  const keys = await loadServerKeys(db, password);
  return { db, keys };
}

function getCtx() {
  if (!ctxPromise) {
    ctxPromise = init().catch((e) => {
      ctxPromise = null; // tenta de novo na próxima requisição
      throw e;
    });
  }
  return ctxPromise;
}

export default function handler(req, res) {
  return handle(req, res, getCtx);
}
