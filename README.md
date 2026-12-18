# Recado da Lanchonete — Chat em Tempo Real

Chat completo em **Node.js + TypeScript + WebSocket** (`ws`), com identidade de **lanchonete retrô anos 50**: teal, creme, vermelho-cereja, faixa xadrez e letreiro em itálico.

## Como rodar

```bash
npm install
npm start        # compila e sobe em http://localhost:4103
npm test         # compila + roda os testes (núcleo + integração WebSocket)
```

Abre `http://localhost:4103`, **cria tua conta** (apelido + senha) ou faz login e senta no balcão. Sala direta: `http://localhost:4103/?room=dev` (a identidade vem da conta, não da URL). Pra testar com outra pessoa na mesma rede, troca `localhost` pelo IP da máquina. Variável `PORT` muda a porta (padrão 4103).

## Conta e login 🔐

- **Criar conta / entrar** com apelido + senha; o apelido vira identidade da conta — registrou, ninguém entra com ele sem a senha (acabou o impersonation de nick)
- Auth **no servidor local**: senha com **scrypt + salt por conta**, sessão com token aleatório (no disco fica só o SHA-256 do token), validade de 7 dias
- Contas/sessões persistem em `data/contas.json` (fora do Git; `CHAT_DATA_FILE` muda o caminho) — reiniciar o servidor não apaga conta nem derruba login
- WebSocket só entra com token válido; nick mandado pelo cliente é ignorado, mensagem/presença carregam o `accountId` da conta; mesma conta não fica online em duas janelas
- Rotas: `POST /api/auth/register`, `POST /api/auth/login`, `GET /api/auth/me`, `POST /api/auth/logout` (Bearer)

## Funcionalidades

- **Salas**: geral, dev, games, musica + criar sala nova pelo botão `+`; mensagens isoladas por sala
- **Presença online/offline**: lista de quem tá online (e em qual sala) e quem saiu, com horário da última vez visto; avisos de entrada/saída na conversa
- **Histórico** das últimas 50 mensagens ao entrar/trocar de sala (com mensagens demo de boas-vindas)
- **"Está digitando…"** em tempo real
- Apelido único **por conta registrada** e entre os online; validação de apelido, sala e tamanho da mensagem (500 caracteres)
- **Anti-flood**: máximo de 10 mensagens a cada 10 segundos por pessoa
- **Reconexão automática** no front com espera progressiva; heartbeat no servidor derruba conexão morta pra presença não mentir
- Contador de caracteres, Enter pra enviar, layout responsivo

## Protocolo WebSocket (`/ws`, JSON)

Cliente → servidor: `join {token, room}` (token da conta; nick vem do servidor), `message {text}`, `typing`, `switch-room {room}`, `create-room {room}`, `ping`.

Servidor → cliente: `hello`, `welcome {you, history, users, rooms}`, `message {message}`, `presence {users, rooms}`, `rooms`, `room-created`, `switched`, `typing {nick, room}`, `pong`, `error {message}`.

`GET /api/health` mostra quantos estão online e as salas.

## Estrutura

```
src/chat.ts    núcleo: salas, presença, histórico, regras (testável sem rede)
src/auth.ts    contas (scrypt + salt) e sessões
src/app.ts     HTTP estático + servidor WebSocket (local e Vercel)
src/server.ts  ponto de entrada local
api/server.ts  ponto de entrada na Vercel (exporta o servidor como função)
vercel.json    rewrites + maxDuration da função
public/        front (HTML/CSS/JS puro)
tests/         testes do núcleo + integração com clientes WebSocket reais
```

## Deploy na Vercel ☁️

Adaptado pra rodar como **uma Vercel Function** (Fluid compute, que aceita WebSocket):

- `api/server.ts` exporta o mesmo servidor HTTP+WS; `vercel.json` faz rewrite de `/ws`, `/api/auth/*` e `/api/health` pra essa função (`?rota=...`), e os estáticos de `public/` são servidos pelo CDN — identidade visual intacta
- `maxDuration: 300` (máximo do plano gratuito): a conexão **fecha quando a função atinge o limite** — o front reconecta sozinho com espera progressiva, reentra na mesma sala com o token, recarrega o histórico e continua a conversa, sem spam de "entrou/saiu" (flag `reconexao`) e sem ser barrado como "outra janela" (id da aba em `sessionStorage`; outra aba de verdade continua recusada). Tem teste simulando a queda: `tests/reconexao.test.mjs`
- Front usa `wss://` em HTTPS automaticamente; mensagem digitada offline não se perde
- `GET /api/health` mostra `ambiente` e `instancia` (id do processo) pra enxergar troca de instância

### Limitação honesta entre instâncias (fallback atual)

Estado (contas, sessões, presença, histórico) vive **na memória de uma instância** — na Vercel, contas/sessões ainda gravam em `/tmp` (único disco gravável), que some quando a instância recicla. Na prática, com Fluid compute, uma instância atende várias conexões ao mesmo tempo, então o uso normal de portfólio (pouca gente simultânea) cai todo mundo na mesma instância e tudo funciona: presença, salas, mensagens. Mas **não há garantia**: sob carga, uma conexão nova pode cair em outra instância — aí ela não vê quem tá na primeira, o histórico é outro e o token pode não ser reconhecido (o front detecta, limpa a sessão e pede login de novo; se a conta era daquela instância reciclada, precisa criar de novo). É demonstração, não produção.

**Upgrade viável e gratuito** (não provisionado — exige o dono da conta aceitar os termos no Marketplace): **Upstash Redis** (plano free) via Vercel Marketplace, movendo contas/sessões pra hash, presença pra sorted set com heartbeat e mensagens pra pub/sub/streams entre instâncias, como a própria doc da Vercel recomenda. O código já separa núcleo (`chat.ts`), auth (`auth.ts`) e transporte (`app.ts`) pra essa troca ser localizada.

## Limitações honestas

- Histórico e presença vivem **só na memória da instância** — reiniciou/reciclou, zerou (contas locais persistem em `data/contas.json`; na Vercel, só `/tmp` efêmero).
- Um processo/instância só: pra escalar pra várias máquinas precisaria de pub/sub (ex.: Redis) entre instâncias — ver seção Vercel acima.
