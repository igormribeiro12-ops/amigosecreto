/*
 * Par de chaves RSA-3072 do servidor, que cifra no banco os nomes da sala e dos participantes.
 * Na primeira execução o par é gerado e gravado na tabela server_keys. A chave privada nunca vai
 * para o banco em claro: é cifrada com AES-256-GCM, chave derivada (PBKDF2) de AMIGO_KEY_PASSWORD.
 */
import { generateServerKeyPair, sealPrivateKey, openServerKeys, hybridEncrypt, hybridDecrypt } from './crypto.js';

const DEV_PASSWORD = 'somente-para-desenvolvimento';

export function keyPasswordFromEnv() {
  const pw = process.env.AMIGO_KEY_PASSWORD;
  if (pw) return pw;
  if (process.env.VERCEL) {
    throw new Error('AMIGO_KEY_PASSWORD não está configurada no projeto da Vercel.');
  }
  console.warn('AMIGO_KEY_PASSWORD não definida: usando senha de desenvolvimento.');
  return DEV_PASSWORD;
}

export async function loadServerKeys(db, password) {
  let { rows } = await db.query('SELECT * FROM server_keys WHERE id = 1');
  if (rows.length === 0) {
    const kp = await generateServerKeyPair();
    const sealed = await sealPrivateKey(kp.privateKey, password);
    // Se duas instâncias gerarem ao mesmo tempo, só a primeira grava; todas usam a gravada.
    await db.query(
      `INSERT INTO server_keys (id, public_key, sealed_private, salt, iv)
       VALUES (1, $1, $2, $3, $4) ON CONFLICT (id) DO NOTHING`,
      [kp.publicKey, sealed.sealed, sealed.salt, sealed.iv]
    );
    ({ rows } = await db.query('SELECT * FROM server_keys WHERE id = 1'));
  }
  const keys = await openServerKeys(rows[0], password);
  return {
    encrypt: (plaintext, context) => hybridEncrypt(keys.publicKey, plaintext, context),
    decrypt: (payload, context) => hybridDecrypt(keys.privateKey, payload, context),
  };
}
