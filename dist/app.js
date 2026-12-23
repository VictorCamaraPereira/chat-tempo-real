"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.createChatServer = createChatServer;
const http = __importStar(require("http"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const crypto_1 = require("crypto");
const ws_1 = require("ws");
const chat_1 = require("./chat");
const auth_1 = require("./auth");
const email_1 = require("./email");
const PUBLIC_DIR = path.join(__dirname, "..", "public");
const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".png": "image/png",
};
function createChatServer(manager = new chat_1.ChatManager(false), auth = new auth_1.AuthManager(), persistence) {
    const clients = new Map();
    const instanciaId = (0, crypto_1.randomUUID)().slice(0, 8);
    // Limpeza única de 22/12/2026 (contas/salas/mensagens de teste): roda
    // na primeira requisição desta instância, antes de qualquer leitura do
    // Blob, e o marcador no Blob impede repetir em instância nova.
    let limpeza = null;
    const garantirLimpeza = () => {
        if (!persistence)
            return Promise.resolve(null);
        limpeza ??= persistence.limparUmaVez(auth, manager).catch((e) => {
            limpeza = null; // falhou: próxima requisição tenta de novo
            throw e;
        });
        return limpeza;
    };
    // Na Vercel tudo cai numa função só (api/server.ts) via rewrite com
    // ?rota=... — aqui traduzimos de volta pras rotas de sempre. Local, a
    // rota vem direto no caminho e nada muda.
    const ROTA_REWRITE = {
        "auth-register": "/api/auth/register",
        "auth-login": "/api/auth/login",
        "auth-me": "/api/auth/me",
        "auth-logout": "/api/auth/logout",
        "auth-verify": "/api/auth/verify-email",
        "auth-resend": "/api/auth/resend-code",
        "auth-avatar": "/api/auth/avatar",
        "auth-atualizar": "/api/auth/atualizar-cadastro",
        health: "/api/health",
    };
    const server = http.createServer((req, res) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const pathname = ROTA_REWRITE[url.searchParams.get("rota") ?? ""] ?? url.pathname;
        const staticMap = {
            "/": "index.html", "/index.html": "index.html",
            "/style.css": "style.css", "/app.js": "app.js",
            "/manifest.webmanifest": "manifest.webmanifest",
            "/sw.js": "sw.js",
            "/icon-192.png": "icon-192.png",
            "/icon-512.png": "icon-512.png",
            "/icon-maskable-512.png": "icon-maskable-512.png",
            "/apple-touch-icon.png": "apple-touch-icon.png",
        };
        if (pathname.startsWith("/api/auth/")) {
            garantirLimpeza()
                .then(() => handleAuth(req, res, pathname))
                .catch(() => {
                if (!res.headersSent)
                    json(res, 500, { erro: "Erro interno do servidor." });
            });
            return;
        }
        if (req.method === "GET" && pathname === "/api/health") {
            garantirLimpeza()
                .then((relatorio) => {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({
                    ok: true, servico: "chat-tempo-real",
                    ambiente: process.env.VERCEL ? "vercel" : "local",
                    persistencia: persistence ? "vercel-blob" : "local",
                    instancia: instanciaId,
                    online: manager.presence().filter((u) => u.online).length,
                    salas: manager.roomNames(),
                    salasInfo: manager.roomsInfo(),
                    contas: auth.totalContas(),
                    canais: { email: (0, email_1.emailConfigurado)(), sms: (0, email_1.smsConfigurado)() },
                    limpeza: relatorio,
                }));
            })
                .catch(() => json(res, 500, { erro: "Erro interno do servidor." }));
            return;
        }
        if (req.method === "GET" && staticMap[pathname]) {
            const file = path.join(PUBLIC_DIR, staticMap[pathname]);
            res.writeHead(200, { "Content-Type": MIME[path.extname(file)] ?? "text/plain" });
            res.end(fs.readFileSync(file));
            return;
        }
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ erro: "Rota não encontrada." }));
    });
    function json(res, status, payload) {
        res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(payload));
    }
    function lerCorpo(req) {
        return new Promise((resolve, reject) => {
            const partes = [];
            let tamanho = 0;
            req.on("data", (chunk) => {
                tamanho += chunk.length;
                if (tamanho > 256 * 1024)
                    reject(new auth_1.AuthError("Corpo grande demais."));
                else
                    partes.push(chunk);
            });
            req.on("end", () => {
                try {
                    const parsed = JSON.parse(Buffer.concat(partes).toString() || "{}");
                    // null/array/string viravam 500 ao ler corpo.nick
                    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                        return reject(new auth_1.AuthError("Corpo da requisição precisa ser um objeto JSON."));
                    resolve(parsed);
                }
                catch {
                    reject(new auth_1.AuthError("JSON inválido."));
                }
            });
            req.on("error", reject);
        });
    }
    function tokenDoHeader(req) {
        const header = req.headers.authorization ?? "";
        return header.startsWith("Bearer ") ? header.slice(7) : "";
    }
    // Tenta o canal escolhido; se não configurado, tenta o outro. Se nenhum
    // provedor estiver ligado (ou o envio falhar), libera a entrada com
    // verificação pendente em vez de trancar a pessoa fora do chat.
    async function responderVerificacao(res, status, resultado) {
        const canal = resultado.canal ?? "email";
        const destino = { email: resultado.user.email, telefone: resultado.user.telefone };
        let envio = await (0, email_1.enviarCodigo)(canal, destino, resultado.user.nick, resultado.codigo);
        let canalUsado = canal;
        if (envio !== "enviado") {
            const outro = canal === "email" ? "telefone" : "email";
            if ((0, email_1.canalConfigurado)(outro)) {
                const envio2 = await (0, email_1.enviarCodigo)(outro, destino, resultado.user.nick, resultado.codigo);
                if (envio2 === "enviado") {
                    envio = envio2;
                    canalUsado = outro;
                }
            }
        }
        if (envio === "enviado" || (0, email_1.emailDevLocal)())
            return json(res, status, {
                user: resultado.user, pendenteVerificacao: true, canal: canalUsado,
                codigoEnviado: true, canalConfigurado: true,
                ...((0, email_1.emailDevLocal)() ? { codigoDev: resultado.codigo } : {}),
            });
        if ((0, email_1.emailConfigurado)() || (0, email_1.smsConfigurado)())
            return json(res, status, {
                user: resultado.user, pendenteVerificacao: true, verificacaoPendente: true,
                canal, codigoEnviado: false, canalConfigurado: (0, email_1.canalConfigurado)(canal),
                aviso: "Não consegui enviar o código agora. Confere os dados e toca em reenviar.",
            });
        const liberado = auth.liberarSemEnvio(resultado.user.nick);
        if (persistence)
            await persistence.salvar(auth);
        return json(res, status, {
            user: liberado.user, token: liberado.token,
            pendenteVerificacao: false, verificacaoPendente: true,
            canal, codigoEnviado: false, canalConfigurado: (0, email_1.canalConfigurado)(canal),
            aviso: "Envio de código ainda não ligado no servidor — entrada liberada, verificação fica pendente.",
            ...((0, email_1.emailDevLocal)() ? { codigoDev: resultado.codigo } : {}),
        });
    }
    async function handleAuth(req, res, rota) {
        try {
            if (persistence)
                await persistence.carregar(auth);
            if (req.method === "POST" && rota === "/api/auth/register") {
                const corpo = await lerCorpo(req);
                if (!corpo.email)
                    throw new auth_1.AuthError("Informe teu e-mail pra verificar a conta.");
                if (!corpo.telefone)
                    throw new auth_1.AuthError("Informe teu telefone com DDD.");
                const resultado = auth.registrar(corpo.nick, corpo.senha, corpo.email, corpo.telefone, corpo.canal, corpo.aceitouTermos);
                if (persistence)
                    await persistence.salvar(auth);
                if (!resultado.pendenteVerificacao)
                    return json(res, 201, { user: resultado.user, token: resultado.token });
                return responderVerificacao(res, 201, resultado);
            }
            if (req.method === "POST" && rota === "/api/auth/verify-email") {
                const corpo = await lerCorpo(req);
                const resultado = auth.verificarEmail(corpo.nick, corpo.codigo);
                if (persistence)
                    await persistence.salvar(auth);
                return json(res, 200, resultado);
            }
            if (req.method === "POST" && rota === "/api/auth/resend-code") {
                const corpo = await lerCorpo(req);
                const { email, telefone, nick, codigo, canal } = auth.reenviarCodigo(corpo.nick);
                if (persistence)
                    await persistence.salvar(auth);
                const envio = await (0, email_1.enviarCodigo)(canal, { email, telefone }, nick, codigo);
                return json(res, 200, {
                    ok: true, canal, codigoEnviado: envio === "enviado", canalConfigurado: (0, email_1.canalConfigurado)(canal),
                    ...((0, email_1.emailDevLocal)() ? { codigoDev: codigo } : {}),
                });
            }
            if (req.method === "POST" && rota === "/api/auth/atualizar-cadastro") {
                const corpo = await lerCorpo(req);
                const resultado = auth.atualizarCadastro(corpo.nick, corpo.senha, corpo.email, corpo.telefone, corpo.canal, corpo.aceitouTermos);
                if (persistence)
                    await persistence.salvar(auth);
                if (!resultado.pendenteVerificacao)
                    return json(res, 200, { user: resultado.user, token: resultado.token });
                return responderVerificacao(res, 200, resultado);
            }
            if (req.method === "POST" && rota === "/api/auth/login") {
                const corpo = await lerCorpo(req);
                const resultado = auth.login(corpo.nick, corpo.senha, !(0, email_1.emailConfigurado)() && !(0, email_1.smsConfigurado)() && !(0, email_1.emailDevLocal)());
                if (persistence)
                    await persistence.salvar(auth);
                return json(res, 200, resultado);
            }
            if (req.method === "POST" && rota === "/api/auth/avatar") {
                const corpo = await lerCorpo(req);
                const user = auth.atualizarAvatar(tokenDoHeader(req), corpo.avatar ?? null);
                if (persistence)
                    await persistence.salvar(auth);
                // presença/mensagens novas já saem com a foto nova
                for (const client of clients.values()) {
                    const u = manager.getUser(client.id);
                    if (u?.accountId === user.id)
                        u.avatar = user.avatar;
                }
                broadcastAll(presencePayload());
                return json(res, 200, { user });
            }
            if (req.method === "GET" && rota === "/api/auth/me") {
                const user = auth.autenticar(tokenDoHeader(req));
                if (!user)
                    return json(res, 401, { erro: "Sessão inválida ou expirada. Faz login de novo." });
                return json(res, 200, { user });
            }
            if (req.method === "POST" && rota === "/api/auth/logout") {
                auth.logout(tokenDoHeader(req));
                if (persistence)
                    await persistence.salvar(auth);
                return json(res, 200, { ok: true });
            }
            json(res, 404, { erro: "Rota não encontrada." });
        }
        catch (err) {
            if (err instanceof auth_1.AuthError || err instanceof chat_1.ChatError)
                json(res, 400, { erro: err.message, ...("codigo" in err && err.codigo ? { codigo: err.codigo } : {}) });
            else
                throw err;
        }
    }
    const wss = new ws_1.WebSocketServer({
        server, maxPayload: 16 * 1024,
        verifyClient: ({ req }) => {
            const caminho = new URL(req.url ?? "/", "http://localhost").pathname;
            return caminho === "/ws" || caminho === "/api/server";
        },
    });
    function send(client, payload) {
        if (client.ws.readyState === ws_1.WebSocket.OPEN)
            client.ws.send(JSON.stringify(payload));
    }
    function broadcastRoom(room, payload, exceptId) {
        for (const client of clients.values()) {
            if (client.id === exceptId)
                continue;
            const user = manager.getUser(client.id);
            if (user?.online && user.room === room)
                send(client, payload);
        }
    }
    function broadcastAll(payload) {
        for (const client of clients.values()) {
            if (manager.getUser(client.id)?.online)
                send(client, payload);
        }
    }
    function presencePayload() {
        return { type: "presence", users: manager.presence(), rooms: manager.roomsInfo() };
    }
    wss.on("connection", (ws) => {
        const client = { id: (0, crypto_1.randomUUID)(), ws, alive: true };
        clients.set(client.id, client);
        send(client, { type: "hello", rooms: manager.roomsInfo() });
        ws.on("pong", () => { client.alive = true; });
        ws.on("message", async (data) => {
            let msg;
            try {
                const parsed = JSON.parse(data.toString());
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                    return send(client, { type: "error", message: "Mensagem precisa ser um objeto JSON." });
                msg = parsed;
            }
            catch {
                return send(client, { type: "error", message: "Mensagem fora do formato JSON." });
            }
            try {
                switch (msg.type) {
                    case "join": {
                        if (persistence) {
                            await garantirLimpeza();
                            await persistence.carregar(auth);
                            await persistence.carregarHistorico(manager);
                        }
                        const conta = auth.autenticar(msg.token);
                        if (!conta)
                            throw new chat_1.ChatError("Precisa entrar com tua conta primeiro (login ou criar conta).");
                        // Reconexão da MESMA aba (ex.: função atingiu o limite de duração
                        // e a conexão caiu): a conexão nova assume e a velha é derrubada
                        // sem virar "outra janela". Outra aba/conta continua recusada.
                        let reconectando = msg.reconexao === true;
                        const anterior = manager.onlineDaConta(conta.id);
                        if (anterior && anterior.id !== client.id
                            && typeof msg.instancia === "string" && msg.instancia
                            && anterior.clientInstanceId === msg.instancia) {
                            const velho = clients.get(anterior.id);
                            clients.delete(anterior.id); // onGone da velha vira no-op
                            manager.remover(anterior.id);
                            velho?.ws.terminate();
                            reconectando = true;
                        }
                        // identidade vem da conta autenticada — nick mandado pelo cliente é ignorado
                        const user = manager.join(client.id, conta.nick, typeof msg.room === "string" && msg.room.startsWith("dm:") ? "geral" : (msg.room ?? "geral"), conta.id, typeof msg.instancia === "string" ? msg.instancia : undefined, conta.avatar);
                        send(client, {
                            type: "welcome", you: user, reconectando,
                            history: manager.history(user.room),
                            users: manager.presence(), rooms: manager.roomsInfo(),
                            dms: manager.dmList(conta.id),
                        });
                        if (!reconectando) {
                            const sys = manager.systemMessage(user.room, `${user.nick} entrou na sala`);
                            broadcastRoom(user.room, { type: "message", message: sys }, client.id);
                        }
                        broadcastAll(presencePayload());
                        break;
                    }
                    case "message": {
                        const message = manager.sendMessage(client.id, msg.text, Date.now(), msg.replyTo);
                        broadcastRoom(message.room, { type: "message", message });
                        if (message.room.startsWith("dm:")) {
                            const info = manager.dmInfo(message.room);
                            for (const client2 of clients.values()) {
                                const u2 = manager.getUser(client2.id);
                                if (u2?.online && u2.room !== message.room
                                    && info?.participantes.some((p) => p.id === u2.accountId))
                                    send(client2, { type: "dm-message", room: message.room, message, dms: manager.dmList(u2.accountId) });
                            }
                        }
                        // Persiste o histórico no Blob (falha aqui não desfaz a
                        // mensagem já entregue; só registra).
                        if (persistence)
                            await persistence.salvarHistorico(manager).catch((e) => console.error("salvarHistorico:", e));
                        break;
                    }
                    case "edit-message":
                    case "delete-message": {
                        const message = msg.type === "edit-message"
                            ? manager.editMessage(client.id, msg.id, msg.text)
                            : manager.deleteMessage(client.id, msg.id);
                        broadcastRoom(message.room, {
                            type: msg.type === "edit-message" ? "message-edited" : "message-deleted",
                            message,
                        });
                        if (persistence)
                            await persistence.salvarHistorico(manager).catch((e) => console.error("salvarHistorico:", e));
                        break;
                    }
                    case "typing": {
                        const user = manager.getUser(client.id);
                        if (user?.online)
                            broadcastRoom(user.room, { type: "typing", nick: user.nick, room: user.room }, client.id);
                        break;
                    }
                    case "switch-room": {
                        const { user, from } = manager.switchRoom(client.id, msg.room);
                        if (from !== user.room) {
                            broadcastRoom(from, { type: "message", message: manager.systemMessage(from, `${user.nick} saiu da sala`) });
                            broadcastRoom(user.room, { type: "message", message: manager.systemMessage(user.room, `${user.nick} entrou na sala`) }, client.id);
                        }
                        send(client, {
                            type: "switched", room: user.room,
                            history: manager.history(user.room),
                            users: manager.presence(), rooms: manager.roomsInfo(),
                            dms: manager.dmList(user.accountId),
                            dm: manager.dmInfo(user.room) ?? null,
                        });
                        broadcastAll(presencePayload());
                        break;
                    }
                    case "open-dm": {
                        const eu = manager.getUser(client.id);
                        if (!eu?.online)
                            throw new chat_1.ChatError("Você ainda não entrou no chat.");
                        if (persistence)
                            await persistence.carregar(auth);
                        const outro = auth.perfilPublico(msg.accountId);
                        if (!outro)
                            throw new chat_1.ChatError("Essa pessoa não tem conta aqui.");
                        const { user, room } = manager.openDm(client.id, outro);
                        if (persistence)
                            await persistence.salvarHistorico(manager).catch((e) => console.error("salvarHistorico:", e));
                        send(client, {
                            type: "switched", room,
                            history: manager.history(room),
                            users: manager.presence(), rooms: manager.roomsInfo(),
                            dms: manager.dmList(user.accountId),
                            dm: manager.dmInfo(room) ?? null,
                        });
                        broadcastAll(presencePayload());
                        break;
                    }
                    case "create-room": {
                        if (!manager.getUser(client.id)?.online)
                            throw new chat_1.ChatError("Você ainda não entrou no chat.");
                        const room = manager.createRoom(msg.room);
                        if (persistence)
                            await persistence.salvarHistorico(manager).catch((e) => console.error("salvarHistorico:", e));
                        broadcastAll({ type: "rooms", rooms: manager.roomsInfo() });
                        send(client, { type: "room-created", room });
                        break;
                    }
                    case "ping":
                        send(client, { type: "pong" });
                        break;
                    default:
                        send(client, { type: "error", message: `Tipo de mensagem desconhecido: ${String(msg.type)}` });
                }
            }
            catch (err) {
                if (err instanceof chat_1.ChatError)
                    send(client, { type: "error", message: err.message });
                else {
                    console.error(err);
                    send(client, { type: "error", message: "Erro interno do servidor." });
                }
            }
        });
        const onGone = () => {
            if (!clients.has(client.id))
                return;
            clients.delete(client.id);
            const user = manager.leave(client.id);
            if (user) {
                broadcastRoom(user.room, {
                    type: "message",
                    message: manager.systemMessage(user.room, `${user.nick} saiu do chat`),
                });
                broadcastAll(presencePayload());
            }
        };
        ws.on("close", onGone);
        ws.on("error", onGone);
    });
    // heartbeat: derruba conexão morta pra presença não mentir
    const heartbeat = setInterval(() => {
        for (const client of clients.values()) {
            if (!client.alive) {
                client.ws.terminate();
                continue;
            }
            client.alive = false;
            client.ws.ping();
        }
    }, 30_000);
    heartbeat.unref();
    server.on("close", () => clearInterval(heartbeat));
    return { server, wss, manager, auth };
}
