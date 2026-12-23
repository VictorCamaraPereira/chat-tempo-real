"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.vercelBlobBackend = void 0;
exports.createBlobAuthPersistence = createBlobAuthPersistence;
/**
 * Persistência na Vercel (Blob privado), mesmo padrão do encurtador:
 *   chat/contas/<nick-minúsculo>.json   uma conta por blob
 *   chat/sessoes/<hash-do-token>.json   uma sessão por blob
 *   chat/historico.json                 salas + mensagens (documento único)
 * Sem isso, conta criada numa instância não existe na outra, o login
 * quebra sob carga (foi o que o teste real mostrou) e o histórico some
 * a cada cold start. Presença continua por instância de propósito:
 * quem tá online é efêmero por natureza (limitação no README).
 */
const blob_1 = require("@vercel/blob");
const PREFIX = "chat/";
exports.vercelBlobBackend = {
    async listAll(prefix) {
        const out = [];
        let cursor;
        do {
            const page = await (0, blob_1.list)({ prefix, limit: 1000, cursor });
            out.push(...page.blobs.map((b) => b.pathname));
            cursor = page.hasMore ? page.cursor : undefined;
        } while (cursor);
        return out;
    },
    async read(pathname) {
        const result = await (0, blob_1.get)(pathname, { access: "private", useCache: false });
        if (!result || result.statusCode !== 200 || !result.stream)
            return null;
        return await new Response(result.stream).text();
    },
    async write(pathname, body) {
        await (0, blob_1.put)(pathname, body, {
            access: "private",
            addRandomSuffix: false,
            allowOverwrite: true,
            contentType: "application/json",
            cacheControlMaxAge: 60,
        });
    },
    async remove(pathnames) {
        if (pathnames.length)
            await (0, blob_1.del)(pathnames);
    },
};
const HISTORICO_PATH = `${PREFIX}historico.json`;
// Marcador FORA do prefixo chat/: a limpeza roda uma vez só (22/12/2026,
// pedido do dono pra zerar contas/salas/mensagens de teste) e nunca
// apaga dado criado depois dela.
const LIMPEZA_MARKER = "chat-meta/limpeza-2026-12-22.json";
function snapshotToEntities(auth) {
    const { contas, sessoes } = auth.snapshot();
    const map = new Map();
    for (const c of contas)
        map.set(`${PREFIX}contas/${c.nick.toLowerCase()}.json`, JSON.stringify(c));
    for (const s of sessoes)
        map.set(`${PREFIX}sessoes/${s.tokenHash}.json`, JSON.stringify(s));
    return map;
}
function createBlobAuthPersistence(backend = exports.vercelBlobBackend) {
    let ultimoConhecido = new Map();
    let queue = Promise.resolve();
    const serializar = (fn) => {
        const atual = queue.then(fn);
        queue = atual.then(() => undefined, () => undefined);
        return atual;
    };
    return {
        carregar(auth) {
            return serializar(async () => {
                const pathnames = await backend.listAll(PREFIX);
                const entries = await Promise.all(pathnames.map(async (p) => [p, await backend.read(p)]));
                const entities = new Map();
                for (const [p, raw] of entries)
                    if (raw !== null)
                        entities.set(p, raw);
                const contas = [];
                const sessoes = [];
                for (const [pathname, raw] of entities) {
                    try {
                        const parsed = JSON.parse(raw);
                        if (pathname.startsWith(`${PREFIX}contas/`))
                            contas.push(parsed);
                        else if (pathname.startsWith(`${PREFIX}sessoes/`))
                            sessoes.push(parsed);
                    }
                    catch {
                        // entidade corrompida é ignorada, não derruba o chat
                    }
                }
                // Blob é a fonte da verdade: substitui o estado local inteiro.
                // (Mesclar ressuscitaria sessão apagada por logout em outra
                // instância — foi o que o teste pegou.)
                auth.loadSnapshot({ contas, sessoes });
                // Só contas/sessões entram no diff do salvar(): o historico.json
                // tem ciclo próprio e não pode ser apagado como "removido".
                ultimoConhecido = new Map([...entities].filter(([p]) => p.startsWith(`${PREFIX}contas/`) || p.startsWith(`${PREFIX}sessoes/`)));
            });
        },
        salvar(auth) {
            return serializar(async () => {
                const depois = snapshotToEntities(auth);
                const writes = [];
                for (const [pathname, raw] of depois)
                    if (ultimoConhecido.get(pathname) !== raw)
                        writes.push(backend.write(pathname, raw));
                await Promise.all(writes);
                const removidos = [...ultimoConhecido.keys()].filter((p) => !depois.has(p));
                await backend.remove(removidos);
                ultimoConhecido = depois;
            });
        },
        carregarHistorico(manager) {
            return serializar(async () => {
                const raw = await backend.read(HISTORICO_PATH);
                if (!raw)
                    return;
                try {
                    manager.mesclarHistorico(JSON.parse(raw));
                }
                catch {
                    // histórico corrompido não derruba o chat
                }
            });
        },
        salvarHistorico(manager) {
            return serializar(async () => {
                // Mescla o que outra instância gravou antes de sobrescrever,
                // pra mensagem de lá não sumir na nossa gravação.
                const raw = await backend.read(HISTORICO_PATH);
                if (raw) {
                    try {
                        manager.mesclarHistorico(JSON.parse(raw));
                    }
                    catch { /* idem */ }
                }
                await backend.write(HISTORICO_PATH, JSON.stringify(manager.snapshotHistorico()));
            });
        },
        limparUmaVez(auth, manager) {
            return serializar(async () => {
                const marcador = await backend.read(LIMPEZA_MARKER);
                if (marcador) {
                    try {
                        return JSON.parse(marcador);
                    }
                    catch { /* refaz abaixo */ }
                }
                const pathnames = await backend.listAll(PREFIX);
                const contas = pathnames.filter((p) => p.startsWith(`${PREFIX}contas/`)).length;
                const sessoes = pathnames.filter((p) => p.startsWith(`${PREFIX}sessoes/`)).length;
                let salas = [];
                let mensagens = 0;
                const historicoRaw = await backend.read(HISTORICO_PATH);
                if (historicoRaw) {
                    try {
                        const historico = JSON.parse(historicoRaw);
                        salas = Object.keys(historico.salas ?? {});
                        mensagens = Object.values(historico.salas ?? {})
                            .reduce((total, msgs) => total + (Array.isArray(msgs) ? msgs.length : 0), 0);
                    }
                    catch { /* histórico corrompido: apaga do mesmo jeito */ }
                }
                for (let i = 0; i < pathnames.length; i += 100)
                    await backend.remove(pathnames.slice(i, i + 100));
                const restantes = await backend.listAll(PREFIX);
                auth.reset();
                manager.reset();
                ultimoConhecido = new Map();
                const relatorio = {
                    feitaEm: new Date().toISOString(),
                    contasApagadas: contas,
                    sessoesApagadas: sessoes,
                    salasApagadas: salas,
                    mensagensApagadas: mensagens,
                    blobsApagados: pathnames.length,
                    blobsRestantes: restantes.length,
                };
                await backend.write(LIMPEZA_MARKER, JSON.stringify(relatorio));
                return relatorio;
            });
        },
    };
}
