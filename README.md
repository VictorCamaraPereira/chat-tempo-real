# Recado da Lanchonete — Chat em Tempo Real

Chat completo em **Node.js + TypeScript + WebSocket** (`ws`), com identidade de **lanchonete retrô anos 50**: teal, creme, vermelho-cereja, faixa xadrez e letreiro em itálico.

## Como rodar

```bash
npm install
npm start        # compila e sobe em http://localhost:4103
npm test         # compila + roda os testes (núcleo + integração WebSocket)
```

Abra `http://localhost:4103`, **crie sua conta** (apelido + senha) ou faça login para entrar. Sala direta: `http://localhost:4103/?room=dev` (a identidade vem da conta, não da URL). Para testar com outra pessoa na mesma rede, troque `localhost` pelo IP da máquina. A variável `PORT` muda a porta (padrão 4103).

## Conta e login

- **Criar conta** com apelido + **e-mail + telefone** + senha, escolhendo verificar por **e-mail ou telefone (SMS)** com código de 6 números (vale 15 minutos, 5 tentativas); checkbox obrigatório de **termos de uso + maior de 18 anos**. Sem verificar, não entra
- **Contas antigas** (sem e-mail/telefone) passam por **atualização cadastral obrigatória** no login: confirmam e-mail, telefone, termos/maioridade e verificam pelo canal escolhido
- Envio do código: e-mail via **Resend** (`RESEND_API_KEY` + `EMAIL_FROM`) ou **SMTP/Gmail** (`GMAIL_USER` + `GMAIL_APP_PASSWORD`, ou `SMTP_HOST`/`SMTP_PORT`/`SMTP_USER`/`SMTP_PASS`) e SMS via **Twilio** (`TWILIO_ACCOUNT_SID` + `TWILIO_AUTH_TOKEN` + `TWILIO_FROM`) nas variáveis do projeto. Se o canal escolhido não estiver ligado, tenta o outro; se nenhum estiver, a entrada é liberada com verificação pendente (nunca tranca a pessoa fora) e `/api/health` mostra `canais: {email, sms}`
- **Foto de perfil**: toca na tua foto na barra lateral, escolhe a imagem (reduz pra 256px no navegador) e ela aparece na presença, nas mensagens e nas conversas
- Auth **no servidor local**: senha com **scrypt + salt por conta**, sessão com token aleatório (no disco fica só o SHA-256 do token), validade de 7 dias
- Contas/sessões persistem em `data/contas.json` (fora do Git; `CHAT_DATA_FILE` muda o caminho) — reiniciar o servidor não apaga conta nem derruba login
- WebSocket só entra com token válido; nick mandado pelo cliente é ignorado, mensagem/presença carregam o `accountId` da conta; mesma conta não fica online em duas janelas
- Rotas: `POST /api/auth/register`, `POST /api/auth/verify-email`, `POST /api/auth/resend-code`, `POST /api/auth/atualizar-cadastro`, `POST /api/auth/login`, `POST /api/auth/avatar` (Bearer), `GET /api/auth/me`, `POST /api/auth/logout` (Bearer)

## Funcionalidades

- **Salas**: geral, dev, games, musica + criar sala nova pelo botão `+`; mensagens isoladas por sala
- **Conversa privada (PV)**: toca na foto ou no nome da pessoa (na presença ou numa mensagem) e abre o PV direto, estilo Telegram/Discord; lista de **Conversas** com última mensagem e selo de não lidas; terceiro não entra nem ouve o PV dos outros
- **Instalável (PWA)**: manifest + service worker + ícones; no celular aparece "Instalar app" e ele abre em tela cheia, como aplicativo
- **Presença online/offline**: lista de quem está online (e em qual sala) e quem saiu, com horário da última vez visto; avisos de entrada/saída na conversa
- **Histórico** das últimas 50 mensagens ao entrar/trocar de sala (produção sem mensagens demo: sala nasce vazia)
- **Responder** mensagem específica: desliza a bolha pro ladinho (ou botão ↩ responder) e a resposta vai com a citação; tocar na citação volta pra mensagem original
- **Editar e apagar** a própria mensagem (botões na bolha): edição ganha selo "(editada)", exclusão vira "Mensagem apagada" pra todo mundo — inclusive dentro da citação de quem respondeu. Só o dono mexe, o servidor confere pela conta
- **Autoscroll**: mandou, a tela desce junto; mensagem dos outros desce se tu já tá no fim, senão aparece o botão "↓ mensagens novas" sem te arrastar do histórico
- **"Está digitando…"** em tempo real
- Apelido único **por conta registrada** e entre os online; validação de apelido, sala e tamanho da mensagem (500 caracteres)
- **Anti-flood**: máximo de 10 mensagens a cada 10 segundos por pessoa
- **Reconexão automática** no front com espera progressiva; heartbeat no servidor derruba conexão morta para a presença não ficar errada
- Contador de caracteres, Enter para enviar, layout responsivo

## Protocolo WebSocket (`/ws`, JSON)

Cliente → servidor: `join {token, room}` (token da conta; nick vem do servidor), `message {text, replyTo?}`, `edit-message {id, text}`, `delete-message {id}`, `open-dm {accountId}`, `typing`, `switch-room {room}`, `create-room {room}`, `ping`.

Servidor → cliente: `hello`, `welcome {you, history, users, rooms}`, `message {message}`, `message-edited {message}`, `message-deleted {message}`, `dm-message {room, message, dms}`, `presence {users, rooms}`, `rooms`, `room-created`, `switched`, `typing {nick, room}`, `pong`, `error {message}`.

`GET /api/health` mostra quantos estão online e as salas.

## Estrutura

```
src/chat.ts    núcleo: salas, presença, histórico, regras (testável sem rede)
src/auth.ts    contas (scrypt + salt) e sessões
src/blob-auth.ts persistência de contas/sessões/histórico em Blob privado (Vercel)
src/app.ts     HTTP estático + servidor WebSocket (local e Vercel)
src/server.ts  ponto de entrada local
api/server.ts  ponto de entrada na Vercel (exporta o servidor como função)
vercel.json    rewrites + maxDuration da função
public/        front (HTML/CSS/JS puro)
tests/         testes do núcleo + integração com clientes WebSocket reais
```

## Deploy na Vercel

Adaptado para rodar como **uma Vercel Function** (Fluid compute, que aceita WebSocket):

- `api/server.ts` exporta o mesmo servidor HTTP+WS; `vercel.json` faz rewrite de `/ws`, `/api/auth/*` e `/api/health` para essa função (`?rota=...`), e os estáticos de `public/` são servidos pelo CDN — identidade visual intacta
- `maxDuration: 300` (máximo do plano gratuito): a conexão **fecha quando a função atinge o limite** — o front reconecta sozinho com espera progressiva, reentra na mesma sala com o token, recarrega o histórico e continua a conversa, sem spam de "entrou/saiu" (flag `reconexao`) e sem ser barrado como "outra janela" (id da aba em `sessionStorage`; outra aba de verdade continua recusada). Tem teste simulando a queda: `tests/reconexao.test.mjs`
- Front usa `wss://` em HTTPS automaticamente; mensagem digitada offline não se perde
- `GET /api/health` mostra `ambiente` e `instancia` (id do processo) para ver a troca de instância

### Limitação honesta entre instâncias (fallback atual)

**Contas, sessões, salas e histórico persistem em Blob privado** (`src/blob-auth.ts`, mesmo padrão do encurtador: conta/sessão uma entidade por blob, histórico em `chat/historico.json`; recarrega antes de autenticar/entrar e grava antes de responder) — conta criada em uma instância faz login em qualquer outra, o logout vale para todas e o histórico sobrevive a cold start/redeploy. Isso foi corrigido depois que o teste real sob carga mostrou login quebrando entre instâncias. O que continua **por instância**: presença e entrega ao vivo — sob carga, uma conexão nova pode cair em outra instância e não ver quem está online na primeira em tempo real (ao entrar/recarregar, o histórico persistido aparece). É demonstração, não produção.

**Upgrade viável e gratuito** (não provisionado — exige o dono da conta aceitar os termos no Marketplace): **Upstash Redis** (plano gratuito) via Vercel Marketplace, movendo a presença para um sorted set com heartbeat e as mensagens para pub/sub/streams entre instâncias (contas/histórico já persistem no Blob), como a própria documentação da Vercel recomenda. O código já separa núcleo (`chat.ts`), auth (`auth.ts`) e transporte (`app.ts`) para essa troca ser localizada.

## Limitações honestas

- Presença vive **só na memória da instância** (efêmera por natureza). Contas/histórico: local em `data/contas.json` + memória; na Vercel, Blob privado quando o store está conectado (`BLOB_READ_WRITE_TOKEN`), senão `/tmp` efêmero.
- Um processo/instância só: para escalar para várias máquinas, seria preciso de pub/sub (ex.: Redis) entre instâncias — ver seção Vercel acima.
