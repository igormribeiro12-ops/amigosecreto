(() => {
  const form = document.getElementById('create-form');
  const btn = document.getElementById('create-btn');
  const errorBox = document.getElementById('create-error');

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errorBox.hidden = true;
    btn.disabled = true;
    btn.textContent = 'Gerando suas chaves…';
    try {
      const keys = await AS.generateKeyPair();
      btn.textContent = 'Criando sala…';
      const res = await AS.api('POST', '/rooms', {
        body: {
          roomName: form.roomName.value,
          adminName: form.adminName.value,
          publicKey: keys.publicKey,
        },
      });
      AS.saveCreds(res.roomId, {
        participantId: res.participant.participantId,
        participantToken: res.participant.participantToken,
        privateKey: keys.privateKey,
        adminToken: res.adminToken,
      });
      location.href = '/sala.html?id=' + encodeURIComponent(res.roomId);
    } catch (e) {
      errorBox.textContent = e.message;
      errorBox.hidden = false;
      btn.disabled = false;
      btn.textContent = 'Criar sorteio';
    }
  });
})();
