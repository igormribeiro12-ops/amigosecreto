(() => {
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const roomId = params.get('id');

  let creds = null; // { participantId, participantToken, privateKey, adminToken? }
  let me = null; // { participantId, name, admin }
  let room = null;
  let pollTimer = null;

  function show(id, visible) {
    $(id).hidden = !visible;
  }

  function fatal(msg) {
    show('loading', false);
    show('room', false);
    $('fatal-msg').textContent = msg;
    show('fatal', true);
    stopPolling();
  }

  function participantHeaders() {
    return { 'X-Participant-Id': creds.participantId, 'X-Participant-Token': creds.participantToken };
  }

  // ---------- inicialização ----------
  async function init() {
    if (!roomId) return fatal('Link de sala inválido.');

    // Link pessoal (#c=...): grava as credenciais e limpa o endereço.
    const fromHash = AS.credsFromHash();
    if (fromHash) {
      AS.saveCreds(roomId, fromHash);
      history.replaceState(null, '', location.pathname + location.search);
    }
    creds = AS.loadCreds(roomId);

    try {
      room = await AS.api('GET', '/rooms/' + encodeURIComponent(roomId));
    } catch (e) {
      return fatal(e.status === 404 ? 'Esta sala não existe ou foi removida.' : e.message);
    }

    if (creds) {
      try {
        me = await AS.api('GET', '/rooms/' + encodeURIComponent(roomId) + '/me', { headers: participantHeaders() });
      } catch (e) {
        if (e.status === 403) {
          // Credenciais antigas (ex.: a pessoa foi removida pelo administrador).
          AS.forgetCreds(roomId);
          creds = null;
        } else {
          return fatal(e.message);
        }
      }
    }

    show('loading', false);
    show('room', true);
    render();
    startPolling();
  }

  // ---------- renderização ----------
  function render() {
    const open = room.status === 'OPEN';
    const isAdmin = !!(me && me.admin && creds && creds.adminToken);
    const n = room.participants.length;

    document.title = room.name + ' · Amigo Secreto';
    $('room-name').textContent = room.name;
    $('room-status').textContent = open ? 'Aguardando participantes' : 'Sorteio realizado';
    $('room-sub').textContent = open
      ? (me ? 'Assim que todos entrarem, quem organiza faz o sorteio.' : 'Entre com seu nome para participar.')
      : 'Cada participante vê apenas quem tirou.';

    // Participantes
    $('count').textContent = '(' + n + ')';
    const list = $('people');
    list.replaceChildren();
    for (const p of room.participants) {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = p.name;
      li.appendChild(name);
      if (p.admin) li.appendChild(tag('organiza'));
      if (me && p.id === me.participantId) li.appendChild(tag('você'));
      if (isAdmin && open && !p.admin) {
        const rm = document.createElement('button');
        rm.className = 'link-btn';
        rm.textContent = 'remover';
        rm.addEventListener('click', () => removeParticipant(p));
        li.appendChild(rm);
      }
      list.appendChild(li);
    }

    // Entrar / encerrado
    show('join-section', open && !me);
    show('closed-section', !open && !me);

    // Você
    show('me-section', !!me);
    if (me) {
      $('me-name').textContent = me.name;
      $('personal-link').value = AS.personalLink(roomId, creds);
    }

    // Administrador
    show('admin-section', isAdmin);
    if (isAdmin) {
      show('admin-open', open);
      show('admin-drawn', !open);
      $('invite-link').value = AS.inviteLink(roomId);
      const enough = n >= room.minParticipants;
      $('draw-btn').disabled = !enough;
      $('draw-hint').textContent = enough
        ? 'Depois do sorteio ninguém mais consegue entrar na sala.'
        : (room.minParticipants - n === 1 ? 'Falta 1 pessoa' : 'Faltam ' + (room.minParticipants - n) + ' pessoas') +
          ' para poder sortear (mínimo ' + room.minParticipants + ').';
    }

    // Resultado
    show('result-section', !open && !!me);
  }

  function tag(text) {
    const s = document.createElement('span');
    s.className = 'tag';
    s.textContent = text;
    return s;
  }

  // ---------- ações ----------
  $('join-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('join-btn');
    $('join-error').hidden = true;
    btn.disabled = true;
    btn.textContent = 'Gerando suas chaves…';
    try {
      const keys = await AS.generateKeyPair();
      btn.textContent = 'Entrando…';
      const res = await AS.api('POST', '/rooms/' + encodeURIComponent(roomId) + '/participants', {
        body: { name: $('join-name').value, publicKey: keys.publicKey },
      });
      creds = { participantId: res.participantId, participantToken: res.participantToken, privateKey: keys.privateKey };
      AS.saveCreds(roomId, creds);
      me = await AS.api('GET', '/rooms/' + encodeURIComponent(roomId) + '/me', { headers: participantHeaders() });
      await refresh();
      $('backup').open = true;
    } catch (e) {
      $('join-error').textContent = e.message;
      $('join-error').hidden = false;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Entrar';
    }
  });

  $('draw-btn').addEventListener('click', async () => {
    const n = room.participants.length;
    if (!confirm('Sortear entre ' + n + ' pessoas agora? Depois disso ninguém mais pode entrar.')) return;
    const btn = $('draw-btn');
    $('admin-error').hidden = true;
    btn.disabled = true;
    btn.textContent = 'Sorteando…';
    try {
      await AS.api('POST', '/rooms/' + encodeURIComponent(roomId) + '/draw', {
        headers: { 'X-Admin-Token': creds.adminToken },
      });
      await refresh();
    } catch (e) {
      $('admin-error').textContent = e.message;
      $('admin-error').hidden = false;
      await refresh();
    } finally {
      btn.textContent = 'Fazer o sorteio';
    }
  });

  async function removeParticipant(p) {
    if (!confirm('Remover ' + p.name + ' da sala?')) return;
    $('admin-error').hidden = true;
    try {
      await AS.api('DELETE', '/rooms/' + encodeURIComponent(roomId) + '/participants/' + encodeURIComponent(p.id), {
        headers: { 'X-Admin-Token': creds.adminToken },
      });
    } catch (e) {
      $('admin-error').textContent = e.message;
      $('admin-error').hidden = false;
    }
    await refresh();
  }

  let revealed = false;
  $('reveal-btn').addEventListener('click', async () => {
    const btn = $('reveal-btn');
    const out = $('result-name');
    $('result-error').hidden = true;
    if (revealed) {
      out.textContent = '• • •';
      out.classList.remove('shown');
      btn.textContent = 'Revelar';
      revealed = false;
      return;
    }
    btn.disabled = true;
    btn.textContent = 'Abrindo…';
    try {
      const res = await AS.api('GET', '/rooms/' + encodeURIComponent(roomId) + '/result', { headers: participantHeaders() });
      const name = await AS.decryptResult(creds.privateKey, res.encryptedResult, AS.resultContext(roomId, creds.participantId));
      out.textContent = name;
      out.classList.add('shown');
      btn.textContent = 'Esconder';
      revealed = true;
    } catch (e) {
      $('result-error').textContent = e.status
        ? e.message
        : 'Não foi possível abrir o resultado com a chave deste aparelho. Use o seu link pessoal.';
      $('result-error').hidden = false;
      btn.textContent = 'Revelar';
    } finally {
      btn.disabled = false;
    }
  });

  $('copy-invite').addEventListener('click', (ev) => AS.copy($('invite-link').value, ev.currentTarget));
  $('copy-personal').addEventListener('click', (ev) => AS.copy($('personal-link').value, ev.currentTarget));

  // ---------- atualização automática ----------
  async function refresh() {
    try {
      room = await AS.api('GET', '/rooms/' + encodeURIComponent(roomId));
      if (me && !room.participants.some((p) => p.id === me.participantId)) {
        // Foi removido pelo administrador.
        AS.forgetCreds(roomId);
        creds = null;
        me = null;
      }
      render();
      if (room.status !== 'OPEN') stopPolling();
    } catch (e) {
      if (e.status === 404) fatal('Esta sala não existe ou foi removida.');
    }
  }

  function startPolling() {
    if (room.status === 'OPEN' && !pollTimer) pollTimer = setInterval(refresh, 4000);
  }
  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  init();
})();
