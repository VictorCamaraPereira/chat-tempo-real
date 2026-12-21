/**
 * Contas do chat — auth de verdade no servidor local, sem serviço externo.
 * Senha: scrypt (crypto do Node) com salt aleatório por conta, nunca texto puro.
 * Sessão: token aleatório de 32 bytes; no disco guardamos só o SHA-256 dele.
 * Persistência: arquivo JSON local (data/contas.json por padrão).
 * O apelido é a identidade da conta: registrou, ninguém mais entra com ele
 * sem a senha — acabou o "entrar com o nick dos outros".
 */
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { validateNick } from "./chat";

export class AuthError extends Error {}

export interface Conta {
  id: string;
  nick: string;
  salt: string; // hex
  hash: string; // hex (scrypt)
  criadoEm: string;
}

export interface Sessao {
  tokenHash: string;
  contaId: string;
  expiraEm: number;
}

export interface UsuarioPublico {
  id: string;
  nick: string;
}

export const SESSAO_DIAS = 7;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashSenha(senha: string, saltHex: string): string {
  return crypto
    .scryptSync(senha, Buffer.from(saltHex, "hex"), SCRYPT.keylen, SCRYPT)
    .toString("hex");
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export function validarSenha(raw: unknown): string {
  if (typeof raw !== "string" || raw.length < 8)
    throw new AuthError("Senha precisa de pelo menos 8 caracteres.");
  if (raw.length > 128) throw new AuthError("Senha longa demais (máx. 128).");
  return raw;
}

export class AuthManager {
  private contas = new Map<string, Conta>(); // chave: nick minúsculo
  private sessoes = new Map<string, Sessao>(); // chave: hash do token

  /** filePath null = só memória (testes). Padrão: data/contas.json do projeto. */
  constructor(private filePath: string | null = defaultDataFile()) {
    this.carregar();
  }

  private carregar(): void {
    if (!this.filePath || !fs.existsSync(this.filePath)) return;
    try {
      const dados = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as {
        contas?: Conta[];
        sessoes?: Sessao[];
      };
      for (const c of dados.contas ?? []) this.contas.set(c.nick.toLowerCase(), c);
      const agora = Date.now();
      for (const s of dados.sessoes ?? [])
        if (s.expiraEm > agora) this.sessoes.set(s.tokenHash, s);
    } catch {
      // arquivo corrompido não derruba o servidor: começa vazio
    }
  }

  private salvar(): void {
    if (!this.filePath) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          { contas: [...this.contas.values()], sessoes: [...this.sessoes.values()] },
          null,
          2,
        ),
      );
      fs.renameSync(tmp, this.filePath); // escrita atômica, sem arquivo pela metade
    } catch {
      // disco somente-leitura (ex.: função serverless fora do /tmp): a conta
      // continua valendo em memória nesta instância — persistir é best-effort
    }
  }

  registrar(rawNick: unknown, rawSenha: unknown): { user: UsuarioPublico; token: string } {
    const nick = validateNick(rawNick);
    const senha = validarSenha(rawSenha);
    const chave = nick.toLowerCase();
    if (this.contas.has(chave))
      throw new AuthError(`O apelido "${nick}" já tem conta. Faz login com a senha dele, mano.`);
    const salt = crypto.randomBytes(16).toString("hex");
    const conta: Conta = {
      id: crypto.randomUUID(),
      nick,
      salt,
      hash: hashSenha(senha, salt),
      criadoEm: new Date().toISOString(),
    };
    this.contas.set(chave, conta);
    const token = this.abrirSessao(conta.id);
    this.salvar();
    return { user: { id: conta.id, nick: conta.nick }, token };
  }

  login(rawNick: unknown, rawSenha: unknown): { user: UsuarioPublico; token: string } {
    const nick = validateNick(rawNick);
    const senha = typeof rawSenha === "string" ? rawSenha : "";
    const conta = this.contas.get(nick.toLowerCase());
    // mesma mensagem pra nick inexistente e senha errada
    if (!conta || senha.length > 1024) throw new AuthError("Apelido ou senha não conferem.");
    const tentativa = Buffer.from(hashSenha(senha, conta.salt), "hex");
    const esperado = Buffer.from(conta.hash, "hex");
    if (!crypto.timingSafeEqual(tentativa, esperado))
      throw new AuthError("Apelido ou senha não conferem.");
    const token = this.abrirSessao(conta.id);
    this.salvar();
    return { user: { id: conta.id, nick: conta.nick }, token };
  }

  private abrirSessao(contaId: string): string {
    const token = crypto.randomBytes(32).toString("hex");
    this.sessoes.set(hashToken(token), {
      tokenHash: hashToken(token),
      contaId,
      expiraEm: Date.now() + SESSAO_DIAS * 24 * 60 * 60 * 1000,
    });
    return token;
  }

  /** Resolve o token pra conta dona dele, ou null (inválido/expirado). */
  autenticar(token: unknown, agora = Date.now()): UsuarioPublico | null {
    if (typeof token !== "string" || !token) return null;
    const sessao = this.sessoes.get(hashToken(token));
    if (!sessao) return null;
    if (sessao.expiraEm <= agora) {
      this.sessoes.delete(sessao.tokenHash);
      this.salvar();
      return null;
    }
    const conta = [...this.contas.values()].find((c) => c.id === sessao.contaId);
    return conta ? { id: conta.id, nick: conta.nick } : null;
  }

  logout(token: unknown): void {
    if (typeof token !== "string") return;
    if (this.sessoes.delete(hashToken(token))) this.salvar();
  }

  totalContas(): number {
    return this.contas.size;
  }

  /** Apaga todas as contas e sessões (memória + arquivo local). */
  reset(): void {
    this.contas.clear();
    this.sessoes.clear();
    this.salvar();
  }

  /** Snapshot serializável — é o que a persistência externa (Blob) grava. */
  snapshot(): { contas: Conta[]; sessoes: Sessao[] } {
    return { contas: [...this.contas.values()], sessoes: [...this.sessoes.values()] };
  }

  /** Substitui o estado pelo snapshot externo (outra instância gravou). */
  loadSnapshot(dados: { contas?: Conta[]; sessoes?: Sessao[] }): void {
    this.contas.clear();
    this.sessoes.clear();
    for (const c of dados.contas ?? []) this.contas.set(c.nick.toLowerCase(), c);
    const agora = Date.now();
    for (const s of dados.sessoes ?? [])
      if (s.expiraEm > agora) this.sessoes.set(s.tokenHash, s);
  }
}

export function defaultDataFile(): string {
  if (process.env.CHAT_DATA_FILE) return process.env.CHAT_DATA_FILE;
  // Na Vercel o disco do deploy é somente-leitura; só /tmp grava — e some
  // quando a instância recicla (limitação honesta, ver README).
  if (process.env.VERCEL) return path.join("/tmp", "chat-tempo-real-contas.json");
  return path.join(__dirname, "..", "data", "contas.json");
}
