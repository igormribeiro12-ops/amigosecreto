/*
 * Roteador da API. Mesmos caminhos e cabeçalhos que o front-end usa:
 *   POST   /api/rooms
 *   GET    /api/rooms/:id
 *   POST   /api/rooms/:id/participants
 *   GET    /api/rooms/:id/me                    (X-Participant-Id, X-Participant-Token)
 *   DELETE /api/rooms/:id/participants/:pid     (X-Admin-Token)
 *   POST   /api/rooms/:id/draw                  (X-Admin-Token)
 *   GET    /api/rooms/:id/result                (X-Participant-Id, X-Participant-Token)
 * Segredos viajam em cabeçalhos, nunca na URL.
 */
import * as svc from './service.js';

const MAX_BODY = 16 * 1024;

async function readBody(req) {
  if (req.body !== undefined && req.body !== null && req.body !== '') {
    return typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new svc.ApiError(413, 'Requisição muito grande.');
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

/** Extrai "rooms/abc/draw" tanto da URL original quanto do ?path= colocado pela rewrite da Vercel. */
export function apiPath(req) {
  const url = new URL(req.url, 'http://local');
  const fromQuery = url.searchParams.get('path');
  const p = fromQuery !== null ? fromQuery : url.pathname.replace(/^\/api\/?/, '');
  return p.split('/').filter(Boolean).map(decodeURIComponent);
}

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  if (data === undefined) return res.end();
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

export async function handle(req, res, getCtx) {
  try {
    const seg = apiPath(req);
    const m = req.method;
    const h = (name) => req.headers[name.toLowerCase()];
    if (seg[0] !== 'rooms') throw new svc.ApiError(404, 'Não encontrado.');

    if (seg.length === 1 && m === 'POST') {
      const body = await readBody(req);
      return send(res, 201, await svc.createRoom(await getCtx(), body));
    }
    const roomId = seg[1];
    if (seg.length === 2 && m === 'GET') {
      return send(res, 200, await svc.viewRoom(await getCtx(), roomId));
    }
    if (seg.length === 3 && seg[2] === 'participants' && m === 'POST') {
      const body = await readBody(req);
      return send(res, 201, await svc.joinRoom(await getCtx(), roomId, body));
    }
    if (seg.length === 3 && seg[2] === 'me' && m === 'GET') {
      return send(res, 200, await svc.me(await getCtx(), roomId, h('X-Participant-Id'), h('X-Participant-Token')));
    }
    if (seg.length === 4 && seg[2] === 'participants' && m === 'DELETE') {
      await svc.removeParticipant(await getCtx(), roomId, h('X-Admin-Token'), seg[3]);
      return send(res, 204);
    }
    if (seg.length === 3 && seg[2] === 'draw' && m === 'POST') {
      await svc.draw(await getCtx(), roomId, h('X-Admin-Token'));
      return send(res, 204);
    }
    if (seg.length === 3 && seg[2] === 'result' && m === 'GET') {
      return send(
        res,
        200,
        await svc.encryptedResult(await getCtx(), roomId, h('X-Participant-Id'), h('X-Participant-Token'))
      );
    }
    throw new svc.ApiError(404, 'Não encontrado.');
  } catch (e) {
    if (e instanceof svc.ApiError) return send(res, e.status, { error: e.message });
    if (e instanceof SyntaxError) return send(res, 400, { error: 'Requisição inválida.' });
    console.error(e);
    return send(res, 500, { error: e.publicMessage || 'Erro inesperado. Tente novamente.' });
  }
}
