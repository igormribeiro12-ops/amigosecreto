# Amigo Secreto 🎁

Site de sorteio de amigo secreto em que **só cada pessoa consegue ver quem tirou**: nem quem organiza, nem quem tem acesso ao banco de dados.

- Hospedagem: **Vercel**. Páginas estáticas em `public/` e API numa função Node em `api/index.js`.
- Banco de dados: **Postgres** (Neon, pelo Storage da Vercel)
- Front-end: HTML/CSS/JS puro

## Como funciona

1. Alguém cria a sala, informando o nome do grupo e o próprio nome, e vira o **administrador**. O administrador também participa do sorteio.
2. O administrador copia o **link de convite** e manda para o grupo.
3. Cada pessoa abre o link e entra com o próprio nome. A lista se atualiza sozinha.
4. Com pelo menos 3 pessoas, o administrador clica em **Fazer o sorteio**.
5. Cada pessoa abre a sala e clica em **Revelar**. O resultado é decifrado no aparelho dela.

## Criptografia

| O quê | Como fica guardado | Quem consegue ler |
|---|---|---|
| Nome da sala e dos participantes | RSA-3072 (OAEP/SHA-256) + AES-256-GCM, com a **chave pública do servidor** | O servidor, para mostrar a lista |
| Resultado do sorteio | RSA-2048 (OAEP/SHA-256) + AES-256-GCM, com a **chave pública do participante** | **Só o participante**: a chave privada existe apenas no navegador dele |
| Tokens de acesso | Hash SHA-256 | Ninguém (só servem para conferir) |
| Chave privada do servidor | Tabela `server_keys`, cifrada com AES-256-GCM e chave derivada (PBKDF2, 310 mil iterações) de `AMIGO_KEY_PASSWORD` | O servidor, com a senha |

- O par de chaves de cada participante é **gerado no navegador** (WebCrypto). Só a chave pública vai para o servidor.
- No sorteio, os participantes são embaralhados com `crypto.randomInt` e formam um ciclo único. Ninguém tira a si mesmo e não há pares mútuos. Cada resultado é cifrado com a chave pública de quem tirou; os pares existem só na memória durante o sorteio.
- Cada valor cifrado é amarrado ao seu registro (AAD do AES-GCM). Copiar um valor para outra linha faz a decifragem falhar.
- **Link pessoal** ("Abrir em outro aparelho"): carrega a chave privada no fragmento `#`, que o navegador nunca envia ao servidor. Esse link não deve ser compartilhado.
- Content-Security-Policy restrita (só scripts do próprio site), definida em `vercel.json`.

> **Limite honesto:** quem controla o servidor no momento do sorteio poderia alterar o código para registrar os pares. A criptografia protege os dados guardados e protege contra o administrador da sala, mas não contra um servidor adulterado.

## Publicar na Vercel

O projeto já está ligado ao repositório. Cada push na `main` publica automaticamente.

1. **Banco de dados:** no projeto, abra **Storage → Create Database → Neon** (plano gratuito) e clique em **Connect** ao projeto `amigosecreto`. Isso cria a variável `DATABASE_URL`. As tabelas são criadas sozinhas no primeiro acesso.
2. **Senha da chave:** a variável `AMIGO_KEY_PASSWORD` já foi criada em *Settings → Environment Variables*. **Não apague nem troque essa variável:** sem ela, os nomes já gravados não podem mais ser lidos.
3. Depois de conectar o banco, faça um **Redeploy** em *Deployments*, para que a função receba a `DATABASE_URL`.

Se o banco não estiver configurado, o site abre, mas criar uma sala mostra "Banco de dados não configurado (DATABASE_URL)".

## Rodar no computador

Requer Node 20 ou superior.

```bash
npm install
npm run dev      # http://localhost:3000, Postgres em memória (PGlite)
npm test
```

Com `DATABASE_URL` definida, o `npm run dev` usa esse Postgres em vez do banco em memória.

## Estrutura

```
api/index.js        função da Vercel (todas as rotas /api/*)
lib/crypto.js       RSA-OAEP + AES-GCM (WebCrypto), tokens
lib/serverKeys.js   par de chaves do servidor, guardado cifrado no banco
lib/service.js      regras: criar, entrar, remover, sortear, resultado
lib/router.js       rotas HTTP
lib/db.js           Postgres (pg) e esquema
public/             index.html, sala.html, css/, js/ (criptografia no navegador em js/common.js)
scripts/dev.js      servidor local
test/               testes do fluxo completo
```

### API

| Método | Caminho | Cabeçalhos | Descrição |
|---|---|---|---|
| POST | `/api/rooms` | | Cria a sala (`roomName`, `adminName`, `publicKey`) |
| GET | `/api/rooms/{id}` | | Nome, status e participantes |
| POST | `/api/rooms/{id}/participants` | | Entra na sala (`name`, `publicKey`) |
| GET | `/api/rooms/{id}/me` | `X-Participant-Id`, `X-Participant-Token` | Confere quem eu sou |
| DELETE | `/api/rooms/{id}/participants/{pid}` | `X-Admin-Token` | Remove um participante (antes do sorteio) |
| POST | `/api/rooms/{id}/draw` | `X-Admin-Token` | Faz o sorteio |
| GET | `/api/rooms/{id}/result` | `X-Participant-Id`, `X-Participant-Token` | Devolve o **meu** resultado, ainda cifrado |
