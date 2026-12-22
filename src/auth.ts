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

export class AuthError extends Error {
  constructor(message: string, public codigo?: string) { super(message); }
}

export interface Conta {
  id: string;
  nick: string;
  salt: string; // hex
  hash: string; // hex (scrypt)
  criadoEm: string;
  /** conta nova nasce com e-mail; conta antiga (sem e-mail) entra direto */
  email?: string;
  emailVerificado?: boolean;
  telefone?: string;
  /** foto de perfil (data URL pequena, redimensionada no navegador) */
  avatar?: string;
  codigoHash?: string;
  codigoExpiraEm?: number;
  codigoTentativas?: number;
  codigoEnviadoEm?: number;
  codigoCanal?: "email" | "telefone";
  termosAceitosEm?: string;
}

export interface Sessao {
  tokenHash: string;
  contaId: string;
  expiraEm: number;
}

export interface UsuarioPublico {
  id: string;
  nick: string;
  avatar?: string;
  /** só na própria conta */
  email?: string;
  emailVerificado?: boolean;
  telefone?: string;
  cadastroCompleto?: boolean;
}

export function validarTelefone(raw: unknown): string {
  if (typeof raw !== "string") throw new AuthError("Informe teu telefone com DDD.");
  let digitos = raw.replace(/\D/g, "");
  if (digitos.startsWith("55") && digitos.length > 11) digitos = digitos.slice(2);
  if (!/^[1-9]\d{9,10}$/.test(digitos))
    throw new AuthError("Telefone inválido — manda com DDD, ex.: (11) 99999-9999.");
  return digitos;
}

export function validarEmail(raw: unknown): string {
  if (typeof raw !== "string") throw new AuthError("Informe teu e-mail.");
  const email = raw.trim().toLowerCase();
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email))
    throw new AuthError("E-mail inválido, confere aí, mano.");
  return email;
}

/** Foto de perfil: data URL de imagem pequena (o front reduz pra 256px). */
export function validarAvatar(raw: unknown): string | undefined {
  if (raw === null || raw === "") return undefined;
  if (typeof raw !== "string"
      || !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(raw))
    throw new AuthError("Foto inválida — manda uma imagem JPG, PNG ou WebP.");
  if (raw.length > 120_000)
    throw new AuthError("Foto grande demais — tenta uma menor.");
  return raw;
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

  /**
   * Cria a conta pendente de verificação e devolve o código de 6 dígitos
   * pra camada HTTP enviar por e-mail (nunca vai pro cliente). Sem e-mail
   * (uso local/teste antigo), a conta já nasce verificada com sessão.
   */
  registrar(rawNick: unknown, rawSenha: unknown, rawEmail?: unknown, rawTelefone?: unknown, rawCanal?: unknown, aceitouTermos?: unknown):
      { user: UsuarioPublico; token?: string; codigo?: string; canal?: "email" | "telefone"; pendenteVerificacao: boolean } {
    const nick = validateNick(rawNick);
    const senha = validarSenha(rawSenha);
    const email = rawEmail === undefined ? undefined : validarEmail(rawEmail);
    const telefone = rawTelefone === undefined ? undefined : validarTelefone(rawTelefone);
    const canal = rawCanal === "telefone" ? "telefone" : "email";
    if (email && aceitouTermos !== true)
      throw new AuthError("Precisa ler e concordar com os termos e afirmar que é maior de 18 anos.");
    const chave = nick.toLowerCase();
    if (this.contas.has(chave))
      throw new AuthError(`O apelido "${nick}" já tem conta. Faz login com a senha dele, mano.`);
    if (email && [...this.contas.values()].some((c) => c.email === email))
      throw new AuthError("Esse e-mail já tem conta aqui. Faz login, mano.");
    const salt = crypto.randomBytes(16).toString("hex");
    const conta: Conta = {
      id: crypto.randomUUID(),
      nick, email, telefone,
      emailVerificado: !email,
      salt,
      hash: hashSenha(senha, salt),
      criadoEm: new Date().toISOString(),
      termosAceitosEm: email ? new Date().toISOString() : undefined,
    };
    this.contas.set(chave, conta);
    if (!email) {
      const token = this.abrirSessao(conta.id);
      this.salvar();
      return { user: this.publico(conta, true), token, pendenteVerificacao: false };
    }
    const codigo = this.gerarCodigo(conta, canal);
    this.salvar();
    return { user: this.publico(conta, true), codigo, canal, pendenteVerificacao: true };
  }

  private gerarCodigo(conta: Conta, canal: "email" | "telefone" = conta.codigoCanal ?? "email"): string {
    conta.codigoCanal = canal;
    const codigo = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    conta.codigoHash = hashToken(`${conta.id}:${codigo}`);
    conta.codigoExpiraEm = Date.now() + 15 * 60 * 1000;
    conta.codigoTentativas = 0;
    conta.codigoEnviadoEm = Date.now();
    return codigo;
  }

  /** Confere o código do e-mail e, se bater, abre a sessão. */
  verificarEmail(rawNick: unknown, rawCodigo: unknown): { user: UsuarioPublico; token: string } {
    const nick = validateNick(rawNick);
    const conta = this.contas.get(nick.toLowerCase());
    if (!conta?.email) throw new AuthError("Conta não encontrada.");
    if (conta.emailVerificado) throw new AuthError("Esse e-mail já tá verificado. Faz login, mano.");
    const codigo = typeof rawCodigo === "string" ? rawCodigo.trim() : "";
    if (!/^\d{6}$/.test(codigo)) throw new AuthError("Código é de 6 números, confere aí.");
    if (!conta.codigoHash || !conta.codigoExpiraEm || conta.codigoExpiraEm < Date.now())
      throw new AuthError("Código vencido — pede um novo.", "codigo-vencido");
    if ((conta.codigoTentativas ?? 0) >= 5)
      throw new AuthError("Muitas tentativas — pede um código novo.", "codigo-vencido");
    conta.codigoTentativas = (conta.codigoTentativas ?? 0) + 1;
    const tentativa = Buffer.from(hashToken(`${conta.id}:${codigo}`), "hex");
    const esperado = Buffer.from(conta.codigoHash, "hex");
    if (!crypto.timingSafeEqual(tentativa, esperado)) {
      this.salvar();
      throw new AuthError("Código não confere, tenta de novo.");
    }
    conta.emailVerificado = true;
    conta.codigoHash = undefined;
    conta.codigoExpiraEm = undefined;
    conta.codigoTentativas = undefined;
    const token = this.abrirSessao(conta.id);
    this.salvar();
    return { user: this.publico(conta, true), token };
  }

  /** Novo código (com espera de 60s entre envios). Devolve pra camada HTTP enviar. */
  reenviarCodigo(rawNick: unknown): { email: string; telefone?: string; nick: string; codigo: string; canal: "email" | "telefone" } {
    const nick = validateNick(rawNick);
    const conta = this.contas.get(nick.toLowerCase());
    if (!conta?.email) throw new AuthError("Conta não encontrada.");
    if (conta.emailVerificado) throw new AuthError("Esse e-mail já tá verificado. Faz login, mano.");
    if (conta.codigoEnviadoEm && Date.now() - conta.codigoEnviadoEm < 60_000)
      throw new AuthError("Espera um minutinho pra pedir outro código.");
    const codigo = this.gerarCodigo(conta);
    this.salvar();
    return { email: conta.email, telefone: conta.telefone, nick: conta.nick, codigo, canal: conta.codigoCanal ?? "email" };
  }

  private publico(conta: Conta, proprio = false): UsuarioPublico {
    return {
      id: conta.id, nick: conta.nick, avatar: conta.avatar,
      ...(proprio ? {
        email: conta.email,
        emailVerificado: conta.emailVerificado ?? !conta.email,
        telefone: conta.telefone,
        cadastroCompleto: Boolean(conta.email && conta.telefone && conta.emailVerificado),
      } : {}),
    };
  }

  /**
   * Atualização cadastral obrigatória das contas antigas (sem e-mail e/ou
   * telefone): confere a senha, salva telefone e, se o e-mail é novo ou
   * ainda não verificado, gera código — sessão só depois de verificar.
   */
  atualizarCadastro(rawNick: unknown, rawSenha: unknown, rawEmail: unknown, rawTelefone: unknown, rawCanal?: unknown, aceitouTermos?: unknown):
      { user: UsuarioPublico; token?: string; codigo?: string; canal?: "email" | "telefone"; pendenteVerificacao: boolean } {
    const nick = validateNick(rawNick);
    const conta = this.contas.get(nick.toLowerCase());
    const senha = typeof rawSenha === "string" ? rawSenha : "";
    if (!conta || senha.length > 1024) throw new AuthError("Apelido ou senha não conferem.");
    const tentativa = Buffer.from(hashSenha(senha, conta.salt), "hex");
    if (!crypto.timingSafeEqual(tentativa, Buffer.from(conta.hash, "hex")))
      throw new AuthError("Apelido ou senha não conferem.");
    const email = validarEmail(rawEmail);
    const telefone = validarTelefone(rawTelefone);
    const canal = rawCanal === "telefone" ? "telefone" : "email";
    if (aceitouTermos !== true)
      throw new AuthError("Precisa ler e concordar com os termos e afirmar que é maior de 18 anos.");
    conta.termosAceitosEm = new Date().toISOString();
    if ([...this.contas.values()].some((c) => c.id !== conta.id && c.email === email))
      throw new AuthError("Esse e-mail já tem conta aqui.");
    conta.telefone = telefone;
    if (conta.email === email && conta.emailVerificado) {
      const token = this.abrirSessao(conta.id);
      this.salvar();
      return { user: this.publico(conta, true), token, pendenteVerificacao: false };
    }
    conta.email = email;
    conta.emailVerificado = false;
    const codigo = this.gerarCodigo(conta, canal);
    this.salvar();
    return { user: this.publico(conta, true), codigo, canal, pendenteVerificacao: true };
  }

  /** Perfil público de outra conta (pra abrir PV / mostrar foto). */
  perfilPublico(contaId: unknown): UsuarioPublico | null {
    const conta = [...this.contas.values()].find((c) => c.id === contaId);
    return conta ? this.publico(conta) : null;
  }

  atualizarAvatar(token: unknown, rawAvatar: unknown): UsuarioPublico {
    const eu = this.autenticar(token);
    if (!eu) throw new AuthError("Sessão inválida ou expirada. Faz login de novo.");
    const conta = [...this.contas.values()].find((c) => c.id === eu.id)!;
    conta.avatar = validarAvatar(rawAvatar);
    this.salvar();
    return this.publico(conta, true);
  }

  /** Sem provedor de envio ligado, não tranca a pessoa fora: abre sessão
   *  mantendo emailVerificado=false (verificação cobra quando ligar). */
  liberarSemEnvio(rawNick: unknown): { user: UsuarioPublico; token: string } {
    const nick = validateNick(rawNick);
    const conta = this.contas.get(nick.toLowerCase());
    if (!conta) throw new AuthError("Conta não encontrada.");
    const token = this.abrirSessao(conta.id);
    this.salvar();
    return { user: this.publico(conta, true), token };
  }

  login(rawNick: unknown, rawSenha: unknown, permitirSemVerificacao = false): { user: UsuarioPublico; token: string } {
    const nick = validateNick(rawNick);
    const senha = typeof rawSenha === "string" ? rawSenha : "";
    const conta = this.contas.get(nick.toLowerCase());
    // mesma mensagem pra nick inexistente e senha errada
    if (!conta || senha.length > 1024) throw new AuthError("Apelido ou senha não conferem.");
    const tentativa = Buffer.from(hashSenha(senha, conta.salt), "hex");
    const esperado = Buffer.from(conta.hash, "hex");
    if (!crypto.timingSafeEqual(tentativa, esperado))
      throw new AuthError("Apelido ou senha não conferem.");
    if (!conta.email || !conta.telefone)
      throw new AuthError("Atualização cadastral obrigatória: confirma teu e-mail e telefone pra continuar.", "atualizacao-cadastral");
    if (!conta.emailVerificado && !permitirSemVerificacao)
      throw new AuthError("Falta verificar teu e-mail — te mandamos um código de 6 números.", "email-nao-verificado");
    const token = this.abrirSessao(conta.id);
    this.salvar();
    return { user: this.publico(conta, true), token };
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
    return conta ? this.publico(conta, true) : null;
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
