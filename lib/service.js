/*
 * Regras do sorteio: criar sala, entrar, remover, sortear e devolver o resultado (cifrado).
 * ctx = { db, keys }: db de lib/db.js, keys de lib/serverKeys.js.
 */
import { randomInt } from 'node:crypto';
import { importPublicKey, hybridEncrypt, newId, newSecret, hashToken, tokenMatches } from './crypto.js';

export const MIN_PARTICIPANTS = 3;
export const MAX_PARTICIPANTS = 100;
const MAX_NAME = 40;
const MAX_ROOM_NAME = 60;

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const notFound = () => new ApiError(404, 'Sala não encontrada.');
const forbidden = () => new ApiError(403, 'Acesso negado.');

// Contextos (AAD) — o de resultado precisa ser igual ao de public/js/common.js.
export const roomNameContext = (roomId) => 'amigo-secreto/room-name/' + roomId;
export const participantNameContext = (roomId, pid) => 'amigo-secreto/participant-name/' + roomId + '/' + pid;
export const resultContext = (roomId, pid) => 'amigo-secreto/result/' + roomId + '/' + pid;

function clean(value, max, field) {
  if (typeof value !== 'string') throw new ApiError(400, field + ' é obrigatório.');
  const v = value.normalize('NFC').replace(/\p{Cc}/gu, '').replace(/\s+/g, ' ').trim();
  if (!v) throw new ApiError(400, field + ' é obrigatório.');
  if ([...v].length > max) throw new ApiError(400, field + ' pode ter no máximo ' + max + ' caracteres.');
  return v;
}

const comparable = (name) => name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

async function checkKey(publicKey) {
  try {
    return await importPublicKey(publicKey);
  } catch (e) {
    throw new ApiError(400, e.message);
  }
}

function validRoomId(roomId) {
  if (typeof roomId !== 'string' || roomId.length === 0 || roomId.length > 32) throw notFound();
}

async function lockRoom(q, roomId) {
  validRoomId(roomId);
  const { rows } = await q('SELECT * FROM rooms WHERE id = $1 FOR UPDATE', [roomId]);
  if (!rows.length) throw notFound();
  return rows[0];
}

async function listParticipants(q, roomId) {
  const { rows } = await q('SELECT * FROM participants WHERE room_id = $1 ORDER BY seq', [roomId]);
  return rows;
}

async function insertParticipant(q, keys, roomId, name, publicKey, isAdmin) {
  const id = newId();
  const token = newSecret();
  const nameEnc = await keys.encrypt(name, participantNameContext(roomId, id));
  await q(
    `INSERT INTO participants (id, room_id, name_enc, public_key, token_hash, is_admin)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, roomId, nameEnc, publicKey, hashToken(token), isAdmin]
  );
  return { participantId: id, participantToken: token };
}

const nameOf = (keys, p) => keys.decrypt(p.name_enc, participantNameContext(p.room_id, p.id));

function authenticate(participants, participantId, token) {
  const p = participants.find((x) => x.id === participantId);
  if (!p || !tokenMatches(token, p.token_hash)) throw forbidden();
  return p;
}

// ---------- operações ----------

export async function createRoom({ db, keys }, { roomName, adminName, publicKey }) {
  const cleanRoom = clean(roomName, MAX_ROOM_NAME, 'Nome do grupo');
  const cleanAdmin = clean(adminName, MAX_NAME, 'Seu nome');
  await checkKey(publicKey);

  const roomId = newId();
  const adminToken = newSecret();
  const nameEnc = await keys.encrypt(cleanRoom, roomNameContext(roomId));
  const participant = await db.tx(async (q) => {
    await q('INSERT INTO rooms (id, name_enc, admin_token_hash) VALUES ($1, $2, $3)', [
      roomId,
      nameEnc,
      hashToken(adminToken),
    ]);
    return insertParticipant(q, keys, roomId, cleanAdmin, publicKey, true);
  });
  return { roomId, adminToken, participant };
}

export async function viewRoom({ db, keys }, roomId) {
  validRoomId(roomId);
  const { rows } = await db.query('SELECT * FROM rooms WHERE id = $1', [roomId]);
  if (!rows.length) throw notFound();
  const room = rows[0];
  const parts = await listParticipants(db.query, roomId);
  return {
    id: room.id,
    name: await keys.decrypt(room.name_enc, roomNameContext(room.id)),
    status: room.status,
    minParticipants: MIN_PARTICIPANTS,
    maxParticipants: MAX_PARTICIPANTS,
    participants: await Promise.all(
      parts.map(async (p) => ({ id: p.id, name: await nameOf(keys, p), admin: p.is_admin }))
    ),
  };
}

export async function joinRoom({ db, keys }, roomId, { name, publicKey }) {
  const cleanName = clean(name, MAX_NAME, 'Seu nome');
  await checkKey(publicKey);
  return db.tx(async (q) => {
    const room = await lockRoom(q, roomId);
    if (room.status !== 'OPEN') throw new ApiError(409, 'O sorteio desta sala já foi feito.');
    const parts = await listParticipants(q, roomId);
    if (parts.length >= MAX_PARTICIPANTS) throw new ApiError(409, 'A sala está cheia.');
    const key = comparable(cleanName);
    const names = await Promise.all(parts.map((p) => nameOf(keys, p)));
    if (names.some((n) => comparable(n) === key)) {
      throw new ApiError(409, 'Já existe alguém com esse nome na sala. Use um sobrenome ou apelido.');
    }
    return insertParticipant(q, keys, roomId, cleanName, publicKey, false);
  });
}

export async function me({ db, keys }, roomId, participantId, token) {
  validRoomId(roomId);
  const parts = await listParticipants(db.query, roomId);
  const p = authenticate(parts, participantId, token);
  return { participantId: p.id, name: await nameOf(keys, p), admin: p.is_admin };
}

export async function removeParticipant({ db }, roomId, adminToken, participantId) {
  return db.tx(async (q) => {
    const room = await lockRoom(q, roomId);
    if (!tokenMatches(adminToken, room.admin_token_hash)) throw forbidden();
    if (room.status !== 'OPEN') throw new ApiError(409, 'Não é possível remover participantes depois do sorteio.');
    const parts = await listParticipants(q, roomId);
    const target = parts.find((p) => p.id === participantId);
    if (!target) throw new ApiError(404, 'Participante não encontrado.');
    if (target.is_admin) throw new ApiError(400, 'O administrador não pode ser removido.');
    await q('DELETE FROM participants WHERE id = $1', [participantId]);
  });
}

/**
 * Sorteio: embaralha (Fisher-Yates com crypto.randomInt) e cada um tira o próximo — um ciclo único,
 * então ninguém tira a si mesmo e, com 3+ pessoas, não há pares mútuos. Cada resultado é cifrado
 * com a chave pública de quem tirou; os pares só existem em memória durante esta chamada.
 */
export async function draw({ db, keys }, roomId, adminToken) {
  return db.tx(async (q) => {
    const room = await lockRoom(q, roomId);
    if (!tokenMatches(adminToken, room.admin_token_hash)) throw forbidden();
    if (room.status !== 'OPEN') throw new ApiError(409, 'O sorteio desta sala já foi feito.');
    const order = await listParticipants(q, roomId);
    if (order.length < MIN_PARTICIPANTS) {
      throw new ApiError(409, 'São necessárias pelo menos ' + MIN_PARTICIPANTS + ' pessoas para sortear.');
    }
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    for (let i = 0; i < order.length; i++) {
      const giver = order[i];
      const receiver = order[(i + 1) % order.length];
      const resultEnc = await hybridEncrypt(
        await importPublicKey(giver.public_key),
        await nameOf(keys, receiver),
        resultContext(roomId, giver.id)
      );
      await q('UPDATE participants SET result_enc = $1 WHERE id = $2', [resultEnc, giver.id]);
    }
    await q("UPDATE rooms SET status = 'DRAWN', drawn_at = now() WHERE id = $1", [roomId]);
  });
}

/** Devolve o resultado CIFRADO; só o navegador do participante consegue abrir. */
export async function encryptedResult({ db }, roomId, participantId, token) {
  validRoomId(roomId);
  const { rows } = await db.query('SELECT status FROM rooms WHERE id = $1', [roomId]);
  if (!rows.length) throw notFound();
  const p = authenticate(await listParticipants(db.query, roomId), participantId, token);
  if (rows[0].status !== 'DRAWN' || !p.result_enc) throw new ApiError(409, 'O sorteio ainda não foi feito.');
  return { encryptedResult: p.result_enc };
}
