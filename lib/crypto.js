/*
 * Criptografia híbrida (padrão "envelope"), a mesma usada no navegador (public/js/common.js):
 *   1. gera uma chave AES-256 aleatória e cifra o texto com AES-GCM;
 *   2. cifra essa chave AES com a chave PÚBLICA RSA do destinatário (RSA-OAEP / SHA-256).
 * Só quem tem a chave PRIVADA correspondente abre.
 *
 * Formato: "v1.<chaveAES cifrada>.<iv>.<texto cifrado+tag>" (Base64).
 * O "context" vira o AAD do AES-GCM e amarra o valor ao registro a que pertence:
 * copiar o texto cifrado de uma linha para outra no banco faz a decifragem falhar.
 */
import { webcrypto, randomBytes, createHash, timingSafeEqual } from 'node:crypto';

const { subtle } = webcrypto;
const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' };
const MIN_RSA_BITS = 2048;
const enc = new TextEncoder();
const dec = new TextDecoder();

const b64 = (buf) => Buffer.from(buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf).toString('base64');
const unb64 = (s) => new Uint8Array(Buffer.from(s, 'base64'));

export async function hybridEncrypt(publicKey, plaintext, context) {
  const aes = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = randomBytes(12);
  const ct = await subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(context), tagLength: 128 },
    aes,
    enc.encode(plaintext)
  );
  const rawAes = await subtle.exportKey('raw', aes);
  const wrapped = await subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, rawAes);
  return ['v1', b64(wrapped), b64(iv), b64(ct)].join('.');
}

export async function hybridDecrypt(privateKey, payload, context) {
  const parts = String(payload).split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Formato de dado cifrado inválido');
  const rawAes = await subtle.decrypt({ name: 'RSA-OAEP' }, privateKey, unb64(parts[1]));
  const aes = await subtle.importKey('raw', rawAes, 'AES-GCM', false, ['decrypt']);
  const pt = await subtle.decrypt(
    { name: 'AES-GCM', iv: unb64(parts[2]), additionalData: enc.encode(context), tagLength: 128 },
    aes,
    unb64(parts[3])
  );
  return dec.decode(pt);
}

/** Lê e valida uma chave pública RSA enviada pelo navegador (SPKI em Base64). */
export async function importPublicKey(spkiB64) {
  if (typeof spkiB64 !== 'string' || spkiB64.length > 2000 || !/^[A-Za-z0-9+/=]+$/.test(spkiB64)) {
    throw new TypeError('Chave pública inválida');
  }
  let key;
  try {
    key = await subtle.importKey('spki', unb64(spkiB64), RSA, true, ['encrypt']);
  } catch {
    throw new TypeError('Chave pública inválida');
  }
  if (key.algorithm.modulusLength < MIN_RSA_BITS) {
    throw new TypeError('Chave pública RSA menor que ' + MIN_RSA_BITS + ' bits');
  }
  return key;
}

// ---------- par de chaves do servidor ----------

export async function generateServerKeyPair() {
  const kp = await subtle.generateKey(
    { ...RSA, modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['encrypt', 'decrypt']
  );
  return {
    publicKey: b64(await subtle.exportKey('spki', kp.publicKey)),
    privateKey: b64(await subtle.exportKey('pkcs8', kp.privateKey)),
  };
}

async function passwordKey(password, salt, usage) {
  const base = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 310_000 },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage]
  );
}

/** Cifra a chave privada do servidor com AES-256-GCM, chave derivada da senha (PBKDF2). */
export async function sealPrivateKey(pkcs8B64, password) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = await passwordKey(password, salt, 'encrypt');
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, unb64(pkcs8B64));
  return { salt: b64(salt), iv: b64(iv), sealed: b64(ct) };
}

export async function openServerKeys(row, password) {
  const key = await passwordKey(password, unb64(row.salt), 'decrypt');
  let pkcs8;
  try {
    pkcs8 = await subtle.decrypt({ name: 'AES-GCM', iv: unb64(row.iv) }, key, unb64(row.sealed_private));
  } catch {
    throw new Error('Senha da chave do servidor incorreta (AMIGO_KEY_PASSWORD).');
  }
  return {
    publicKey: await subtle.importKey('spki', unb64(row.public_key), RSA, false, ['encrypt']),
    privateKey: await subtle.importKey('pkcs8', pkcs8, RSA, false, ['decrypt']),
  };
}

// ---------- tokens ----------

export const newId = () => randomBytes(12).toString('base64url');
export const newSecret = () => randomBytes(32).toString('base64url');
export const hashToken = (s) => createHash('sha256').update(String(s)).digest('hex');

/** Compara em tempo constante o segredo recebido com o hash guardado. */
export function tokenMatches(secret, storedHash) {
  if (typeof secret !== 'string' || !secret || typeof storedHash !== 'string') return false;
  const a = Buffer.from(hashToken(secret));
  const b = Buffer.from(storedHash);
  return a.length === b.length && timingSafeEqual(a, b);
}
