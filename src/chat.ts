/** Núcleo do chat: salas, presença, histórico e regras — sem depender de rede. */

export interface User {
  id: string;
  /** conta dona da conexão (auth) — a identidade vem da conta, não do cliente */
  accountId?: string;
  /** id da aba (sessionStorage) — reconexão da mesma aba pode assumir a conexão velha */
  clientInstanceId?: string;
  nick: string;
  avatar?: string;
  room: string;
  online: boolean;
  joinedAt: string;
  lastSeenAt: string;
}

export interface ReplyRef {
  id: number;
  nick: string;
  /** trecho da mensagem original (apagada vira "Mensagem apagada") */
  text: string;
}

export interface Message {
  id: number;
  room: string;
  nick: string;
  accountId?: string;
  avatar?: string;
  text: string;
  at: string;
  system?: boolean;
  /** resposta a outra mensagem da mesma sala */
  replyTo?: ReplyRef;
  editedAt?: string;
  /** apagada pelo dono: fica a lápide, o texto some */
  deleted?: boolean;
  /** sobe a cada edição/exclusão — na mescla entre instâncias, a maior vence */
  rev?: number;
}

export class ChatError extends Error {}

export const MAX_MESSAGE = 500;
export const HISTORY_LIMIT = 100;
export const RATE_LIMIT = { max: 10, windowMs: 10_000 };
export const DEFAULT_ROOMS = ["geral", "dev", "games", "musica"];

export function validateNick(raw: unknown): string {
  if (typeof raw !== "string") throw new ChatError("Informe um apelido.");
  const nick = raw.trim().replace(/\s+/g, " ");
  if (nick.length < 2 || nick.length > 20)
    throw new ChatError("Apelido precisa ter de 2 a 20 caracteres.");
  if (/[<>&"']/.test(nick)) throw new ChatError("Apelido com caracteres não permitidos.");
  return nick;
}

export function validateRoom(raw: unknown): string {
  if (typeof raw !== "string") throw new ChatError("Informe a sala.");
  const room = raw.trim().toLowerCase().replace(/\s+/g, "-");
  if (!/^[a-z0-9][a-z0-9-]{1,29}$/.test(room))
    throw new ChatError("Nome de sala: 2 a 30 caracteres, só letras minúsculas, números e hífen.");
  return room;
}

export function validateMessage(raw: unknown): string {
  if (typeof raw !== "string") throw new ChatError("Mensagem inválida.");
  const text = raw.trim();
  if (!text) throw new ChatError("Mensagem vazia não vai, mano.");
  if (text.length > MAX_MESSAGE)
    throw new ChatError(`Mensagem longa demais (máx. ${MAX_MESSAGE} caracteres).`);
  return text;
}

export interface DmInfo {
  room: string;
  participantes: { id: string; nick: string; avatar?: string }[];
}

export interface HistoricoSnapshot {
  salas: Record<string, Message[]>;
  nextId: number;
  dms?: Record<string, DmInfo>;
}

/** Nome interno da sala de PV entre duas contas (ordem fixa). */
export function dmRoomName(a: string, b: string): string {
  return `dm:${[a, b].sort().join(":")}`;
}

export class ChatManager {
  private users = new Map<string, User>();
  private rooms = new Map<string, Message[]>();
  private sentAt = new Map<string, number[]>();
  private dms = new Map<string, DmInfo>();
  private nextId = 1;

  constructor(seedDemo = true) {
    for (const room of DEFAULT_ROOMS) this.rooms.set(room, []);
    if (seedDemo) this.seed();
  }

  private seed(): void {
    const agora = Date.now();
    const demo: [string, string, number][] = [
      ["Atendente", "Boa tarde! Sentem-se, o milk-shake de hoje é de morango 🍓", 42],
      ["Ana", "alguém viu o jogo ontem? que final maluco", 35],
      ["Rafa", "vi! e hoje tem revanche, quem cola na sala games?", 33],
      ["Atendente", "Recado no quadro: criem salas novas pelo botão + ali do lado.", 20],
      ["Bia", "cheguei! esse chat é rápido demais, tá ligado?", 8],
    ];
    for (const [nick, text, minAtras] of demo) {
      this.pushMessage("geral", nick, text, new Date(agora - minAtras * 60000));
    }
    this.pushMessage("dev", "Atendente", "Sala dev aberta: tragam seus bugs, a gente resolve no balcão.", new Date(agora - 50 * 60000));
  }

  private pushMessage(room: string, nick: string, text: string, at = new Date(), system = false, accountId?: string, replyTo?: ReplyRef, avatar?: string): Message {
    const msg: Message = { id: this.nextId++, room, nick, accountId, avatar, text, at: at.toISOString(), system, replyTo, rev: 0 };
    const list = this.rooms.get(room)!;
    list.push(msg);
    if (list.length > HISTORY_LIMIT) list.splice(0, list.length - HISTORY_LIMIT);
    return msg;
  }

  /** Salas + mensagens pra persistir (presença é efêmera, fica fora). */
  snapshotHistorico(): HistoricoSnapshot {
    const salas: Record<string, Message[]> = {};
    for (const [nome, msgs] of this.rooms) salas[nome] = [...msgs];
    const dms: Record<string, DmInfo> = {};
    for (const [nome, info] of this.dms) dms[nome] = info;
    return { salas, nextId: this.nextId, dms };
  }

  /**
   * Mescla o histórico persistido (outra instância/cold start) com o
   * desta instância: união de salas e mensagens por id — a versão
   * persistida vence em id repetido (ex.: seed demo regenerado a cada
   * boot não sobrescreve o histórico real já salvo).
   */
  mesclarHistorico(externo: HistoricoSnapshot | null | undefined): void {
    if (!externo || typeof externo !== "object") return;
    for (const [nome, msgs] of Object.entries(externo.salas ?? {})) {
      if (!Array.isArray(msgs)) continue;
      const porId = new Map<number, Message>();
      for (const m of this.rooms.get(nome) ?? []) porId.set(m.id, m);
      for (const m of msgs)
        if (m && typeof m.id === "number" && typeof m.text === "string") {
          // id repetido: vence a revisão maior (edição/exclusão feita
          // nesta instância não é desfeita pela cópia velha do Blob, e
          // vice-versa). Empate: a persistida vence (seed demo).
          const atual = porId.get(m.id);
          if (!atual || (m.rev ?? 0) >= (atual.rev ?? 0))
            porId.set(m.id, { ...m, room: nome });
        }
      const lista = [...porId.values()].sort((a, b) => a.id - b.id);
      this.rooms.set(nome, lista.slice(-HISTORY_LIMIT));
    }
    for (const [nome, info] of Object.entries(externo.dms ?? {}))
      if (info?.participantes?.length === 2 && !this.dms.has(nome)) {
        this.dms.set(nome, info);
        if (!this.rooms.has(nome)) this.rooms.set(nome, []);
      }
    const maiorId = Math.max(0, ...[...this.rooms.values()].flat().map((m) => m.id));
    this.nextId = Math.max(this.nextId, externo.nextId ?? 1, maiorId + 1);
  }

  /** Zera salas/mensagens/presença em memória: só as salas padrão, vazias. */
  reset(): void {
    this.users.clear();
    this.sentAt.clear();
    this.dms.clear();
    this.rooms.clear();
    for (const room of DEFAULT_ROOMS) this.rooms.set(room, []);
    this.nextId = 1;
  }

  roomNames(): string[] {
    return [...this.rooms.keys()].filter((r) => !r.startsWith("dm:"));
  }

  roomsInfo() {
    return this.roomNames().map((name) => ({
      name,
      online: [...this.users.values()].filter((u) => u.online && u.room === name).length,
      messages: this.rooms.get(name)!.length,
    }));
  }

  createRoom(raw: unknown): string {
    const room = validateRoom(raw);
    if (this.rooms.has(room)) throw new ChatError(`A sala "${room}" já existe.`);
    if (this.rooms.size >= 50) throw new ChatError("Limite de salas atingido.");
    this.rooms.set(room, []);
    return room;
  }

  history(room: string, limit = 50): Message[] {
    const list = this.rooms.get(room);
    if (!list) throw new ChatError(`Sala "${room}" não existe.`);
    return list.slice(-limit);
  }

  join(id: string, rawNick: unknown, rawRoom: unknown = "geral", accountId?: string, clientInstanceId?: string, avatar?: string): User {
    const nick = validateNick(rawNick);
    const room = validateRoom(rawRoom);
    if (!this.rooms.has(room)) throw new ChatError(`Sala "${room}" não existe. Crie ela primeiro.`);
    const emUso = [...this.users.values()].some(
      (u) => u.online && u.id !== id && u.nick.toLowerCase() === nick.toLowerCase());
    if (emUso) throw new ChatError(`O apelido "${nick}" já está online. Escolhe outro, mano.`);
    if (accountId && [...this.users.values()].some((u) => u.online && u.id !== id && u.accountId === accountId))
      throw new ChatError("Essa conta já está online em outra janela. Fecha a outra pra entrar aqui.");
    // mesma conta entrando de novo substitui o registro offline dela —
    // senão "Quem tá por aqui" repete a conta com vários horários
    for (const antigo of [...this.users.values()])
      if (!antigo.online && ChatManager.mesmaConta(antigo, nick, accountId))
        this.users.delete(antigo.id);
    const user: User = {
      id, accountId, clientInstanceId, nick, avatar, room, online: true,
      joinedAt: new Date().toISOString(), lastSeenAt: new Date().toISOString(),
    };
    this.users.set(id, user);
    return user;
  }

  getUser(id: string): User | undefined {
    return this.users.get(id);
  }

  /** Conexão online atual de uma conta, se houver (pra reconexão/takeover). */
  onlineDaConta(accountId: string): User | undefined {
    return [...this.users.values()].find((u) => u.online && u.accountId === accountId);
  }

  /** Remove sem deixar rastro de presença (conexão substituída na reconexão). */
  remover(id: string): void {
    this.users.delete(id);
    this.sentAt.delete(id);
  }

  switchRoom(id: string, rawRoom: unknown): { user: User; from: string } {
    const user = this.requireUser(id);
    if (typeof rawRoom === "string" && rawRoom.startsWith("dm:")) {
      const info = this.dms.get(rawRoom);
      if (!info || !user.accountId || !info.participantes.some((p) => p.id === user.accountId))
        throw new ChatError("Essa conversa privada não é tua, mano.");
      const from = user.room;
      user.room = rawRoom;
      user.lastSeenAt = new Date().toISOString();
      return { user, from };
    }
    const room = validateRoom(rawRoom);
    if (!this.rooms.has(room)) throw new ChatError(`Sala "${room}" não existe.`);
    const from = user.room;
    user.room = room;
    user.lastSeenAt = new Date().toISOString();
    return { user, from };
  }

  /** Identidade da presença: a conta manda; nick é o reserva (uso local). */
  private static mesmaConta(u: User, nick: string, accountId?: string): boolean {
    return accountId && u.accountId
      ? u.accountId === accountId
      : u.nick.toLowerCase() === nick.toLowerCase();
  }

  leave(id: string): User | undefined {
    const user = this.users.get(id);
    if (!user) return undefined;
    user.online = false;
    user.lastSeenAt = new Date().toISOString();
    this.sentAt.delete(id);
    // uma linha por conta: registros offline antigos dela somem, fica só
    // este, com o horário mais recente
    for (const antigo of [...this.users.values()])
      if (antigo.id !== id && !antigo.online
          && ChatManager.mesmaConta(antigo, user.nick, user.accountId))
        this.users.delete(antigo.id);
    // mantém no máximo 20 offline recentes pra lista de presença não virar bagunça
    const offline = [...this.users.values()].filter((u) => !u.online)
      .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
    for (const extra of offline.slice(20)) this.users.delete(extra.id);
    return user;
  }

  presence(): User[] {
    // deduplica por conta mesmo se sobrar registro velho: online vence,
    // senão fica o visto mais recente — nunca a mesma conta repetida
    const porConta = new Map<string, User>();
    for (const u of this.users.values()) {
      const chave = u.accountId ?? `nick:${u.nick.toLowerCase()}`;
      const atual = porConta.get(chave);
      if (!atual
          || (u.online && !atual.online)
          || (u.online === atual.online && u.lastSeenAt > atual.lastSeenAt))
        porConta.set(chave, u);
    }
    return [...porConta.values()].sort((a, b) =>
      Number(b.online) - Number(a.online) || a.nick.localeCompare(b.nick));
  }

  usersInRoom(room: string): User[] {
    return this.presence().filter((u) => u.room === room);
  }

  private requireUser(id: string): User {
    const user = this.users.get(id);
    if (!user || !user.online) throw new ChatError("Você ainda não entrou no chat.");
    return user;
  }

  sendMessage(id: string, rawText: unknown, now = Date.now(), replyToId?: unknown): Message {
    const user = this.requireUser(id);
    const text = validateMessage(rawText);
    let replyTo: ReplyRef | undefined;
    if (replyToId !== undefined && replyToId !== null) {
      const alvo = this.findMessage(user.room, replyToId);
      if (!alvo || alvo.system)
        throw new ChatError("A mensagem que tu tá respondendo não existe mais nessa sala.");
      replyTo = {
        id: alvo.id, nick: alvo.nick,
        text: alvo.deleted ? "Mensagem apagada" : alvo.text.slice(0, 160),
      };
    }
    const stamps = (this.sentAt.get(id) ?? []).filter((t) => now - t < RATE_LIMIT.windowMs);
    if (stamps.length >= RATE_LIMIT.max)
      throw new ChatError("Calma aí, mano: muitas mensagens seguidas. Espera uns segundos.");
    stamps.push(now);
    this.sentAt.set(id, stamps);
    user.lastSeenAt = new Date(now).toISOString();
    return this.pushMessage(user.room, user.nick, text, new Date(now), false, user.accountId, replyTo, user.avatar);
  }

  private findMessage(room: string, rawId: unknown): Message | undefined {
    if (typeof rawId !== "number" || !Number.isInteger(rawId)) return undefined;
    return this.rooms.get(room)?.find((m) => m.id === rawId);
  }

  /** Só o dono mexe na própria mensagem (conta manda; nick é o reserva local). */
  private ownMessage(id: string, rawId: unknown): { user: User; msg: Message } {
    const user = this.requireUser(id);
    const msg = this.findMessage(user.room, rawId);
    if (!msg || msg.system)
      throw new ChatError("Mensagem não encontrada nessa sala.");
    const dono = msg.accountId && user.accountId
      ? msg.accountId === user.accountId
      : msg.nick === user.nick;
    if (!dono) throw new ChatError("Só quem mandou pode editar ou apagar essa mensagem.");
    if (msg.deleted) throw new ChatError("Essa mensagem já foi apagada.");
    return { user, msg };
  }

  editMessage(id: string, rawId: unknown, rawText: unknown, now = Date.now()): Message {
    const { user, msg } = this.ownMessage(id, rawId);
    msg.text = validateMessage(rawText);
    msg.editedAt = new Date(now).toISOString();
    msg.rev = (msg.rev ?? 0) + 1;
    // quem respondeu citando ela vê o texto novo no trecho
    for (const outra of this.rooms.get(msg.room) ?? [])
      if (outra.replyTo?.id === msg.id) outra.replyTo.text = msg.text.slice(0, 160);
    user.lastSeenAt = new Date(now).toISOString();
    return msg;
  }

  deleteMessage(id: string, rawId: unknown, now = Date.now()): Message {
    const { user, msg } = this.ownMessage(id, rawId);
    msg.text = "";
    msg.deleted = true;
    msg.editedAt = new Date(now).toISOString();
    msg.rev = (msg.rev ?? 0) + 1;
    // a citação nas respostas também some — apagar é apagar
    for (const outra of this.rooms.get(msg.room) ?? [])
      if (outra.replyTo?.id === msg.id) outra.replyTo.text = "Mensagem apagada";
    user.lastSeenAt = new Date(now).toISOString();
    return msg;
  }

  /** Abre (ou reabre) o PV com outra conta e entra nele. */
  openDm(id: string, outro: { id: string; nick: string; avatar?: string }): { user: User; from: string; room: string } {
    const user = this.requireUser(id);
    if (!user.accountId) throw new ChatError("Precisa de conta pra conversar no privado.");
    if (outro.id === user.accountId) throw new ChatError("PV contigo mesmo não rola, mano.");
    const room = dmRoomName(user.accountId, outro.id);
    if (!this.rooms.has(room)) this.rooms.set(room, []);
    this.dms.set(room, {
      room,
      participantes: [
        { id: user.accountId, nick: user.nick, avatar: user.avatar },
        { id: outro.id, nick: outro.nick, avatar: outro.avatar },
      ],
    });
    const from = user.room;
    user.room = room;
    user.lastSeenAt = new Date().toISOString();
    return { user, from, room };
  }

  /** PVs de uma conta, com quem é a conversa e a última mensagem. */
  dmList(accountId?: string) {
    if (!accountId) return [];
    return [...this.dms.values()]
      .filter((d) => d.participantes.some((p) => p.id === accountId))
      .map((d) => {
        const outro = d.participantes.find((p) => p.id !== accountId)!;
        const msgs = this.rooms.get(d.room) ?? [];
        const ultima = [...msgs].reverse().find((m) => !m.system);
        return {
          room: d.room,
          outro,
          ultimaMensagem: ultima
            ? { nick: ultima.nick, text: ultima.deleted ? "Mensagem apagada" : ultima.text.slice(0, 60), at: ultima.at }
            : null,
        };
      })
      .sort((a, b) => (b.ultimaMensagem?.at ?? "").localeCompare(a.ultimaMensagem?.at ?? ""));
  }

  dmInfo(room: string): DmInfo | undefined {
    return this.dms.get(room);
  }

  systemMessage(room: string, text: string): Message {
    return this.pushMessage(room, "sistema", text, new Date(), true);
  }
}
