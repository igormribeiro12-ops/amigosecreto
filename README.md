# Amigo Secreto 🎁

Site de sorteio de amigo secreto em que **só cada pessoa consegue ver quem tirou**, nem quem organiza e nem quem tem acesso ao banco de dados.

- Back-end: Java 21 + Spring Boot 3
- Banco de dados: H2 (banco 100% Java, gravado em arquivo em `./data/`)
- Front-end: HTML/CSS/JS puro, servido pelo próprio Spring Boot

## Como funciona

1. Alguém cria a sala, informando o nome do grupo e o próprio nome, e vira o **administrador**. O administrador também participa do sorteio.
2. O administrador copia o **link de convite** e manda para o grupo.
3. Cada pessoa abre o link e entra com o próprio nome. A lista de quem já entrou se atualiza sozinha.
4. Quando todos tiverem entrado (mínimo de 3), o administrador clica em **Fazer o sorteio**.
5. Cada pessoa abre a sala e clica em **Revelar** para ver o seu amigo secreto. O resultado é decifrado no próprio aparelho.

O administrador pode remover participantes antes do sorteio. Depois do sorteio ninguém mais entra e o sorteio não pode ser refeito.

## Criptografia

| O quê | Como fica guardado | Quem consegue ler |
|---|---|---|
| Nome da sala e dos participantes | RSA-3072 (OAEP/SHA-256) + AES-256-GCM, com a **chave pública do servidor** | O servidor, para mostrar a lista de participantes |
| Resultado do sorteio ("quem eu tirei") | RSA-2048 (OAEP/SHA-256) + AES-256-GCM, com a **chave pública do participante** | **Só o participante**: a chave privada existe apenas no navegador dele |
| Tokens de acesso (admin e participantes) | Hash SHA-256 | Ninguém (só serve para conferir) |
| Chave privada do servidor | Arquivo `data/server-key.enc`, cifrado com AES-256-GCM e chave derivada (PBKDF2, 310 mil iterações) da senha `AMIGO_KEY_PASSWORD` | O servidor, com a senha |

Detalhes:

- **O par de chaves de cada participante é gerado no navegador** (WebCrypto) quando ele entra. Só a chave pública vai para o servidor.
- No sorteio, o servidor embaralha os participantes com `SecureRandom` e forma um ciclo único: cada pessoa tira a seguinte. Assim ninguém tira a si mesmo e, com 3 ou mais pessoas, ninguém forma par com quem o tirou. Cada resultado é cifrado com a chave pública de quem tirou. Os pares sorteados existem só na memória durante o sorteio; no banco fica apenas o texto cifrado.
- Cada valor cifrado é amarrado ao registro a que pertence (AAD do AES-GCM). Copiar o resultado de uma linha para outra no banco faz a decifragem falhar.
- **Link pessoal:** na sala, "Abrir em outro aparelho" mostra um link com as credenciais e a chave privada no fragmento `#`, que o navegador **nunca envia ao servidor**. Serve para abrir o resultado em outro celular ou depois de limpar os dados do navegador. Esse link não deve ser compartilhado.
- A página usa uma Content-Security-Policy restrita (só scripts do próprio site) para proteger a chave guardada no navegador.

> **Limite honesto:** quem controla o servidor *no momento do sorteio* poderia alterar o código para registrar os pares. A criptografia protege os dados guardados (banco, backups, o administrador da sala), mas não protege contra um servidor adulterado.

## Rodando

Você precisa do **Java 21** (por exemplo, o [Temurin](https://adoptium.net/)). O Maven não precisa ser instalado: o projeto já traz o `mvnw`.

```bash
export AMIGO_KEY_PASSWORD='uma-senha-forte-e-longa'   # protege a chave privada do servidor
./mvnw spring-boot:run
```

Depois abra http://localhost:8080.

Para gerar o `.jar`:

```bash
./mvnw package
java -jar target/amigosecreto-1.0.0.jar
```

Para rodar os testes:

```bash
./mvnw test
```

### Configuração

| Variável | Padrão | Para quê |
|---|---|---|
| `AMIGO_KEY_PASSWORD` | senha de desenvolvimento, com aviso no log | Senha que cifra a chave privada do servidor. **Obrigatória em produção.** Se for perdida, os nomes já gravados não podem mais ser lidos. |
| `AMIGO_DB_PASSWORD` | vazio | Senha do banco H2 |
| `PORT` | `8080` | Porta HTTP |

Os dados ficam em `./data/` (banco e chave do servidor). Essa pasta está no `.gitignore`. Faça backup dela junto com a senha.

### Publicando no Railway

A Vercel **não serve** para este projeto: ela não roda servidores Java e não tem disco permanente para o banco. O Railway roda o `Dockerfile` do projeto.

1. Em https://railway.com, clique em **New Project → Deploy from GitHub repo** e escolha `amigosecreto`. O Railway usa o `Dockerfile` sozinho.
2. No serviço criado, abra **Variables** e adicione `AMIGO_KEY_PASSWORD` com uma senha forte. Guarde essa senha.
3. Clique com o botão direito no serviço → **Attach Volume** e use o caminho **`/app/data`**. Sem o volume, o banco é apagado a cada novo deploy.
4. Em **Settings → Networking**, clique em **Generate Domain**. O site fica em `https://<nome>.up.railway.app`.

O mesmo `Dockerfile` funciona no Render, no Fly.io ou em qualquer VPS com Docker. Sempre monte um volume em `/app/data`.

### Em produção

- **Use HTTPS.** O navegador só libera a criptografia (WebCrypto) em HTTPS ou em `localhost`.
- Defina `AMIGO_KEY_PASSWORD` e guarde-a fora do servidor.

## Estrutura

```
src/main/java/com/amigosecreto/
  crypto/   HybridCrypto (RSA-OAEP + AES-GCM), ServerKeyManager (chave do servidor), Tokens
  domain/   Room, Participant (entidades JPA), RoomRepository
  service/  RoomService: criar, entrar, remover, sortear, resultado
  web/      RoomController (API REST), tratamento de erros, cabeçalhos de segurança
src/main/resources/static/
  index.html, sala.html, css/style.css
  js/common.js   criptografia no navegador, API e armazenamento local
  js/index.js    criar sala
  js/sala.js     sala: entrar, administrar, revelar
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
