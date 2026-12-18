import { test } from "node:test";
import assert from "node:assert/strict";
import { ChatManager, ChatError, validateNick, validateRoom, validateMessage, HISTORY_LIMIT, RATE_LIMIT } from "../dist/chat.js";

test("validateNick aceita e normaliza", () => {
  assert.equal(validateNick("  Victor  "), "Victor");
  assert.equal(validateNick("Ana   Maria"), "Ana Maria");
  assert.equal(validateNick("x".repeat(20)).length, 20);
});
for (const ruim of ["", "a", "x".repeat(21), "<script>", 'a"b', "o'brien", null, 42]) {
  test(`validateNick rejeita ${JSON.stringify(ruim)}`, () => assert.throws(() => validateNick(ruim), ChatError));
}

test("validateRoom normaliza e valida", () => {
  assert.equal(validateRoom("Geral"), "geral");
  assert.equal(validateRoom("minha sala"), "minha-sala");
  assert.equal(validateRoom("dev-2"), "dev-2");
});
for (const ruim of ["", "a", "-comeca-hifen", "com_underline", "acentuação", "x".repeat(31), null]) {
  test(`validateRoom rejeita ${JSON.stringify(ruim)}`, () => assert.throws(() => validateRoom(ruim), ChatError));
}

test("validateMessage", () => {
  assert.equal(validateMessage("  oi  "), "oi");
  assert.equal(validateMessage("x".repeat(500)).length, 500);
  assert.throws(() => validateMessage("   "), ChatError);
  assert.throws(() => validateMessage("x".repeat(501)), ChatError);
  assert.throws(() => validateMessage(null), ChatError);
});

test("salas padrão e histórico demo", () => {
  const m = new ChatManager();
  assert.deepEqual(m.roomNames(), ["geral", "dev", "games", "musica"]);
  assert.ok(m.history("geral").length >= 5);
  assert.throws(() => m.history("nada"), ChatError);
  const semDemo = new ChatManager(false);
  assert.equal(semDemo.history("geral").length, 0);
});

test("join, presença online/offline e apelido duplicado", () => {
  const m = new ChatManager(false);
  const a = m.join("1", "Victor", "geral");
  assert.equal(a.online, true);
  m.join("2", "Ana", "dev");
  assert.throws(() => m.join("3", "victor", "geral"), /já está online/);
  assert.throws(() => m.join("3", "Bia", "sala-que-nao-existe"), ChatError);
  assert.equal(m.presence().filter((u) => u.online).length, 2);
  m.leave("1");
  const presenca = m.presence();
  assert.equal(presenca[0].online, true); // online primeiro
  assert.equal(presenca.find((u) => u.nick === "Victor").online, false);
  // depois de sair, o apelido libera
  assert.equal(m.join("9", "Victor", "geral").online, true);
});

test("mensagens vão pra sala certa e respeitam o limite do histórico", () => {
  const m = new ChatManager(false);
  m.join("1", "Victor", "geral");
  const msg = m.sendMessage("1", "salve, mano");
  assert.equal(msg.room, "geral"); assert.equal(msg.nick, "Victor");
  assert.equal(m.history("geral").length, 1);
  assert.equal(m.history("dev").length, 0);
  assert.throws(() => m.sendMessage("ninguem", "oi"), ChatError);
});

test("histórico é cortado no limite", () => {
  const m = new ChatManager(false);
  m.join("1", "Victor", "geral");
  for (let i = 0; i < HISTORY_LIMIT + 25; i++) {
    // espaça no tempo pra não bater no rate limit
    m.sendMessage("1", `msg ${i}`, Date.now() + i * 2000);
  }
  assert.equal(m.history("geral", 1000).length, HISTORY_LIMIT);
  assert.equal(m.history("geral", 1)[0].text, `msg ${HISTORY_LIMIT + 24}`);
});

test("rate limit barra flood e libera depois da janela", () => {
  const m = new ChatManager(false);
  m.join("1", "Victor", "geral");
  const t0 = Date.now();
  for (let i = 0; i < RATE_LIMIT.max; i++) m.sendMessage("1", `oi ${i}`, t0 + i);
  assert.throws(() => m.sendMessage("1", "mais uma", t0 + 100), /muitas mensagens/);
  const depois = m.sendMessage("1", "voltei", t0 + RATE_LIMIT.windowMs + 1000);
  assert.equal(depois.text, "voltei");
});

test("trocar de sala e criar sala", () => {
  const m = new ChatManager(false);
  m.join("1", "Victor", "geral");
  const { user, from } = m.switchRoom("1", "dev");
  assert.equal(from, "geral"); assert.equal(user.room, "dev");
  assert.throws(() => m.switchRoom("1", "nada"), ChatError);
  assert.equal(m.createRoom("Estudos"), "estudos");
  assert.throws(() => m.createRoom("estudos"), /já existe/);
  assert.ok(m.roomNames().includes("estudos"));
  const info = m.roomsInfo().find((r) => r.name === "dev");
  assert.equal(info.online, 1);
});

test("usersInRoom filtra por sala", () => {
  const m = new ChatManager(false);
  m.join("1", "Victor", "geral");
  m.join("2", "Ana", "geral");
  m.join("3", "Bia", "dev");
  assert.equal(m.usersInRoom("geral").length, 2);
  assert.equal(m.usersInRoom("dev").length, 1);
});
