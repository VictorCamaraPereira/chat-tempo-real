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
import { del, get, list, put } from "@vercel/blob";
import type { AuthManager } from "./auth";
import type { ChatManager, HistoricoSnapshot } from "./chat";

const PREFIX = "chat/";

export interface BlobBackend {
  listAll(prefix: string): Promise<string[]>;
  read(pathname: string): Promise<string | null>;
  write(pathname: string, body: string): Promise<void>;
  remove(pathnames: string[]): Promise<void>;
}

export const vercelBlobBackend: BlobBackend = {
  async listAll(prefix) {
    const out: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, limit: 1000, cursor });
      out.push(...page.blobs.map((b) => b.pathname));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return out;
  },
  async read(pathname) {
    const result = await get(pathname, { access: "private", useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return await new Response(result.stream as never).text();
  },
  async write(pathname, body) {
    await put(pathname, body, {
      access: "private",
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: "application/json",
      cacheControlMaxAge: 60,
    });
  },
  async remove(pathnames) {
    if (pathnames.length) await del(pathnames);
  },
};

export interface AuthPersistence {
  carregar(auth: AuthManager): Promise<void>;
  salvar(auth: AuthManager): Promise<void>;
  carregarHistorico(manager: ChatManager): Promise<void>;
  salvarHistorico(manager: ChatManager): Promise<void>;
  limparUmaVez(auth: AuthManager, manager: ChatManager): Promise<LimpezaRelatorio>;
}

export interface LimpezaRelatorio {
  feitaEm: string;
  contasApagadas: number;
  sessoesApagadas: number;
  salasApagadas: string[];
  mensagensApagadas: number;
  blobsApagados: number;
  blobsRestantes: number;
}

const HISTORICO_PATH = `${PREFIX}historico.json`;
// Marcador FORA do prefixo chat/: a limpeza roda uma vez só (21/12/2026,
// pedido do dono pra zerar contas/salas/mensagens de teste) e nunca
// apaga dado criado depois dela.
const LIMPEZA_MARKER = "chat-meta/limpeza-2026-12-21.json";

function snapshotToEntities(auth: AuthManager): Map<string, string> {
  const { contas, sessoes } = auth.snapshot();
  const map = new Map<string, string>();
  for (const c of contas) map.set(`${PREFIX}contas/${c.nick.toLowerCase()}.json`, JSON.stringify(c));
  for (const s of sessoes) map.set(`${PREFIX}sessoes/${s.tokenHash}.json`, JSON.stringify(s));
  return map;
}

export function createBlobAuthPersistence(backend: BlobBackend = vercelBlobBackend): AuthPersistence {
  let ultimoConhecido = new Map<string, string>();
  let queue: Promise<void> = Promise.resolve();
  const serializar = <T>(fn: () => Promise<T>): Promise<T> => {
    const atual = queue.then(fn);
    queue = atual.then(() => undefined, () => undefined);
    return atual;
  };
  return {
    carregar(auth) {
      return serializar(async () => {
        const pathnames = await backend.listAll(PREFIX);
        const entries = await Promise.all(
          pathnames.map(async (p) => [p, await backend.read(p)] as const),
        );
        const entities = new Map<string, string>();
        for (const [p, raw] of entries) if (raw !== null) entities.set(p, raw);
        const contas = [];
        const sessoes = [];
        for (const [pathname, raw] of entities) {
          try {
            const parsed = JSON.parse(raw);
            if (pathname.startsWith(`${PREFIX}contas/`)) contas.push(parsed);
            else if (pathname.startsWith(`${PREFIX}sessoes/`)) sessoes.push(parsed);
          } catch {
            // entidade corrompida é ignorada, não derruba o chat
          }
        }
        // Blob é a fonte da verdade: substitui o estado local inteiro.
        // (Mesclar ressuscitaria sessão apagada por logout em outra
        // instância — foi o que o teste pegou.)
        auth.loadSnapshot({ contas, sessoes });
        // Só contas/sessões entram no diff do salvar(): o historico.json
        // tem ciclo próprio e não pode ser apagado como "removido".
        ultimoConhecido = new Map(
          [...entities].filter(([p]) => p.startsWith(`${PREFIX}contas/`) || p.startsWith(`${PREFIX}sessoes/`)),
        );
      });
    },
    salvar(auth) {
      return serializar(async () => {
        const depois = snapshotToEntities(auth);
        const writes: Promise<void>[] = [];
        for (const [pathname, raw] of depois)
          if (ultimoConhecido.get(pathname) !== raw) writes.push(backend.write(pathname, raw));
        await Promise.all(writes);
        const removidos = [...ultimoConhecido.keys()].filter((p) => !depois.has(p));
        await backend.remove(removidos);
        ultimoConhecido = depois;
      });
    },
    carregarHistorico(manager) {
      return serializar(async () => {
        const raw = await backend.read(HISTORICO_PATH);
        if (!raw) return;
        try {
          manager.mesclarHistorico(JSON.parse(raw) as HistoricoSnapshot);
        } catch {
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
          try { manager.mesclarHistorico(JSON.parse(raw) as HistoricoSnapshot); } catch { /* idem */ }
        }
        await backend.write(HISTORICO_PATH, JSON.stringify(manager.snapshotHistorico()));
      });
    },
    limparUmaVez(auth, manager) {
      return serializar(async () => {
        const marcador = await backend.read(LIMPEZA_MARKER);
        if (marcador) {
          try { return JSON.parse(marcador) as LimpezaRelatorio; } catch { /* refaz abaixo */ }
        }
        const pathnames = await backend.listAll(PREFIX);
        const contas = pathnames.filter((p) => p.startsWith(`${PREFIX}contas/`)).length;
        const sessoes = pathnames.filter((p) => p.startsWith(`${PREFIX}sessoes/`)).length;
        let salas: string[] = [];
        let mensagens = 0;
        const historicoRaw = await backend.read(HISTORICO_PATH);
        if (historicoRaw) {
          try {
            const historico = JSON.parse(historicoRaw) as HistoricoSnapshot;
            salas = Object.keys(historico.salas ?? {});
            mensagens = Object.values(historico.salas ?? {})
              .reduce((total, msgs) => total + (Array.isArray(msgs) ? msgs.length : 0), 0);
          } catch { /* histórico corrompido: apaga do mesmo jeito */ }
        }
        for (let i = 0; i < pathnames.length; i += 100)
          await backend.remove(pathnames.slice(i, i + 100));
        const restantes = await backend.listAll(PREFIX);
        auth.reset();
        manager.reset();
        ultimoConhecido = new Map();
        const relatorio: LimpezaRelatorio = {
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
