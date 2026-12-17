import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { webcrypto } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { handle } from '../lib/router.js';
import { createPgliteDb, migrate } from '../lib/db.js';
import { loadServerKeys } from '../lib/serverKeys.js';
import { hybridDecrypt } from '../lib/crypto.js';
import { resultContext } from '../lib/service.js';

const { subtle } = webcrypto;
let server, base, db;

before(async () => {
  db = createPgliteDb(new PGlite());
  await migrate(db);
  const ctx = { db, keys: await loadServerKeys(db, 'senha-de-teste') };
  server = http.createServer((req, res) => handle(req, res, async () => ctx));
  await new Promise((r) => server.listen(0, r));
  base = 'http://127.0.0.1:' + server.address().port + '/api';
});
after(() => server.close());

async function keys() {
  const kp = await subtle.generateKey(
    { name: 'RSA-OAEP', hash: 'SHA-256', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['encrypt', 'decrypt']
  );
  return { kp, pub: Buffer.from(await subtle.exportKey('spki', kp.publicKey)).toString('base64') };
}

async function call(method, path, { body, headers } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

test('fluxo completo: cada um só abre o próprio resultado', async () => {
  const people = [];
  const ka = await keys();
  const created = await call('POST', '/rooms', {
    body: { roomName: 'Família Silva 2026', adminName: 'Ana', publicKey: ka.pub },
  });
  assert.equal(created.status, 201);
  const { roomId, adminToken } = created.data;
  people.push({ name: 'Ana', kp: ka.kp, id: created.data.participant.participantId, token: created.data.participant.participantToken });

  const join = async (name) => {
    const k = await keys();
    const r = await call('POST', `/rooms/${roomId}/participants`, { body: { name, publicKey: k.pub } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    return { name, kp: k.kp, id: r.data.participantId, token: r.data.participantToken };
  };

  people.push(await join('Bruno'));
  // com 2 pessoas não sorteia
  assert.equal((await call('POST', `/rooms/${roomId}/draw`, { headers: { 'X-Admin-Token': adminToken } })).status, 409);
  people.push(await join('Carla'), await join('Diego'), await join('Érica 🎄'));

  // nome repetido (ignorando acento/caixa)
  const dup = await call('POST', `/rooms/${roomId}/participants`, { body: { name: 'carla', publicKey: (await keys()).pub } });
  assert.equal(dup.status, 409);

  // admin remove alguém
  const extra = await join('Intruso');
  assert.equal((await call('DELETE', `/rooms/${roomId}/participants/${extra.id}`, { headers: { 'X-Admin-Token': adminToken } })).status, 204);

  // quem não é admin não sorteia
  assert.equal((await call('POST', `/rooms/${roomId}/draw`, { headers: { 'X-Admin-Token': people[1].token } })).status, 403);
  assert.equal((await call('POST', `/rooms/${roomId}/draw`, { headers: { 'X-Admin-Token': adminToken } })).status, 204);
  // não sorteia de novo e ninguém entra depois
  assert.equal((await call('POST', `/rooms/${roomId}/draw`, { headers: { 'X-Admin-Token': adminToken } })).status, 409);
  assert.equal((await call('POST', `/rooms/${roomId}/participants`, { body: { name: 'Atrasado', publicKey: (await keys()).pub } })).status, 409);

  const view = await call('GET', `/rooms/${roomId}`);
  assert.equal(view.data.status, 'DRAWN');
  assert.equal(view.data.name, 'Família Silva 2026');
  assert.deepEqual(view.data.participants.map((p) => p.name), ['Ana', 'Bruno', 'Carla', 'Diego', 'Érica 🎄']);

  const drawn = {};
  const cipher = {};
  for (const p of people) {
    const r = await call('GET', `/rooms/${roomId}/result`, { headers: { 'X-Participant-Id': p.id, 'X-Participant-Token': p.token } });
    assert.equal(r.status, 200);
    cipher[p.name] = r.data.encryptedResult;
    drawn[p.name] = await hybridDecrypt(p.kp.privateKey, r.data.encryptedResult, resultContext(roomId, p.id));
  }
  const names = people.map((p) => p.name).sort();
  assert.deepEqual(Object.values(drawn).sort(), names); // todos tirados uma vez
  for (const [g, r] of Object.entries(drawn)) assert.notEqual(g, r); // ninguém tira a si mesmo

  // a chave de outra pessoa não abre
  await assert.rejects(hybridDecrypt(people[1].kp.privateKey, cipher.Ana, resultContext(roomId, people[0].id)));
  // nem o admin busca o resultado de outra pessoa
  const steal = await call('GET', `/rooms/${roomId}/result`, { headers: { 'X-Participant-Id': people[1].id, 'X-Participant-Token': adminToken } });
  assert.equal(steal.status, 403);

  // no banco não há nomes nem tokens em texto puro
  const rooms = (await db.query('SELECT * FROM rooms')).rows;
  const parts = (await db.query('SELECT * FROM participants')).rows;
  const envelope = /^v1\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+\.[A-Za-z0-9+/=]+$/;
  for (const r of rooms) assert.match(r.name_enc, envelope);
  for (const p of parts) {
    assert.match(p.name_enc, envelope);
    assert.match(p.result_enc, envelope);
    assert.match(p.token_hash, /^[0-9a-f]{64}$/);
  }
  const dump = JSON.stringify([rooms, parts, (await db.query('SELECT * FROM server_keys')).rows]);
  for (const s of ['Família Silva', 'Érica', adminToken, people[1].token]) {
    assert.ok(!dump.includes(s), 'encontrado em texto puro no banco: ' + s);
  }
});

test('chave pública inválida é recusada', async () => {
  const r = await call('POST', '/rooms', { body: { roomName: 'X', adminName: 'Y', publicKey: 'lixo' } });
  assert.equal(r.status, 400);
});

test('sala inexistente dá 404 e rota desconhecida também', async () => {
  assert.equal((await call('GET', '/rooms/naoexiste')).status, 404);
  assert.equal((await call('GET', '/qualquer')).status, 404);
});

test('rewrite da Vercel (?path=) é entendida', async () => {
  const res = await fetch(base.replace('/api', '/api/index?path=rooms/naoexiste'));
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, 'Sala não encontrada.');
});
