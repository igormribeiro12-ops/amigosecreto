/*
 * Funções compartilhadas: criptografia no navegador (WebCrypto), chamadas à API e
 * armazenamento local das credenciais.
 *
 * A chave PRIVADA de cada participante é gerada aqui e nunca é enviada ao servidor.
 * Só ela abre o resultado do sorteio, que o servidor cifrou com a chave pública correspondente.
 */
const AS = (() => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  const STORAGE_PREFIX = 'amigo-secreto:sala:';

  // ---------- Base64 ----------
  function toB64(buf) {
    const bytes = new Uint8Array(buf);
    let s = '';
    for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function fromB64(s) {
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  }
  function toB64Url(text) {
    return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64Url(s) {
    const b = s.replace(/-/g, '+').replace(/_/g, '/');
    return atob(b + '='.repeat((4 - (b.length % 4)) % 4));
  }

  // ---------- Criptografia ----------
  const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' };

  function ensureCrypto() {
    if (!window.isSecureContext || !window.crypto || !crypto.subtle) {
      throw new Error('Este navegador não liberou a criptografia. Abra o site por HTTPS (ou localhost).');
    }
  }

  /** Gera o par RSA-OAEP 2048 do participante. Retorna as duas chaves em Base64. */
  async function generateKeyPair() {
    ensureCrypto();
    const kp = await crypto.subtle.generateKey(
      { ...RSA, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
      true,
      ['encrypt', 'decrypt']
    );
    const spki = await crypto.subtle.exportKey('spki', kp.publicKey);
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', kp.privateKey);
    return { publicKey: toB64(spki), privateKey: toB64(pkcs8) };
  }

  /** Mesmo contexto (AAD) usado no servidor em RoomService.resultContext. */
  function resultContext(roomId, participantId) {
    return 'amigo-secreto/result/' + roomId + '/' + participantId;
  }

  /** Abre o envelope "v1.<chave AES cifrada>.<iv>.<texto cifrado>" com a chave privada local. */
  async function decryptResult(privateKeyB64, payload, context) {
    ensureCrypto();
    const parts = payload.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Resultado em formato desconhecido.');
    const priv = await crypto.subtle.importKey('pkcs8', fromB64(privateKeyB64), RSA, false, ['decrypt']);
    const rawAes = await crypto.subtle.decrypt({ name: 'RSA-OAEP' }, priv, fromB64(parts[1]));
    const aes = await crypto.subtle.importKey('raw', rawAes, 'AES-GCM', false, ['decrypt']);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromB64(parts[2]), additionalData: enc.encode(context), tagLength: 128 },
      aes,
      fromB64(parts[3])
    );
    return dec.decode(plain);
  }

  // ---------- API ----------
  async function api(method, path, { body, headers } = {}) {
    const res = await fetch('/api' + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(headers || {}) },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    if (res.status === 204) return null;
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      /* resposta sem corpo */
    }
    if (!res.ok) {
      const err = new Error((data && data.error) || 'Erro de comunicação com o servidor.');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // ---------- Credenciais locais ----------
  function saveCreds(roomId, creds) {
    localStorage.setItem(STORAGE_PREFIX + roomId, JSON.stringify(creds));
  }
  function loadCreds(roomId) {
    try {
      const raw = localStorage.getItem(STORAGE_PREFIX + roomId);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }
  function forgetCreds(roomId) {
    localStorage.removeItem(STORAGE_PREFIX + roomId);
  }

  /**
   * Link pessoal: as credenciais vão no fragmento (#), que o navegador NUNCA envia ao servidor.
   */
  function personalLink(roomId, creds) {
    return location.origin + '/sala.html?id=' + encodeURIComponent(roomId) + '#c=' + toB64Url(JSON.stringify(creds));
  }
  function inviteLink(roomId) {
    return location.origin + '/sala.html?id=' + encodeURIComponent(roomId);
  }
  function credsFromHash() {
    const m = location.hash.match(/^#c=([A-Za-z0-9_-]+)$/);
    if (!m) return null;
    try {
      const c = JSON.parse(fromB64Url(m[1]));
      if (c && c.participantId && c.participantToken && c.privateKey) return c;
    } catch (_) {
      /* link corrompido */
    }
    return null;
  }

  // ---------- UI ----------
  async function copy(text, button) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    if (button) {
      const old = button.textContent;
      button.textContent = 'Copiado!';
      setTimeout(() => (button.textContent = old), 1600);
    }
  }

  return {
    generateKeyPair, decryptResult, resultContext, api,
    saveCreds, loadCreds, forgetCreds, personalLink, inviteLink, credsFromHash, copy,
  };
})();
