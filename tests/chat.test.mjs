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

test("responder cita a mensagem certa e valida o alvo", () => {
  const m = new ChatManager(false);
  m.join("1", "Victor", "geral", "conta-v");
  m.join("2", "Ana", "geral", "conta-a");
  const original = m.sendMessage("2", "alguém viu o jogo?");
  const resposta = m.sendMessage("1", "vi sim!", Date.now(), original.id);
  assert.equal(resposta.replyTo.id, original.id);
  assert.equal(resposta.replyTo.nick, "Ana");
  assert.match(resposta.replyTo.text, /jogo/);
  assert.throws(() => m.sendMessage("1", "oi", Date.now(), 9999), /não existe mais/);
  assert.throws(() => m.sendMessage("1", "oi", Date.now(), "abc"), /não existe mais/);
  const sistema = m.systemMessage("geral", "Ana entrou na sala");
  assert.throws(() => m.sendMessage("1", "oi", Date.now(), sistema.id), /não existe mais/);
  // alvo de outra sala não vale
  m.join("3", "Bia", "dev", "conta-b");
  const deDev = m.sendMessage("3", "segredo do dev");
  assert.throws(() => m.sendMessage("1", "oi", Date.now(), deDev.id), /não existe mais/);
});

test("editar e apagar: só o dono, citação acompanha, lápide fica", () => {
  const m = new ChatManager(false);
  m.join("1", "Victor", "geral", "conta-v");
  m.join("2", "Ana", "geral", "conta-a");
  const msg = m.sendMessage("1", "texto com erro");
  const resposta = m.sendMessage("2", "entendi", Date.now(), msg.id);
  assert.throws(() => m.editMessage("2", msg.id, "invadi"), /Só quem mandou/);
  assert.throws(() => m.deleteMessage("2", msg.id), /Só quem mandou/);
  const editada = m.editMessage("1", msg.id, "texto corrigido");
  assert.equal(editada.text, "texto corrigido");
  assert.ok(editada.editedAt);
  assert.equal(resposta.replyTo.text, "texto corrigido");
  assert.throws(() => m.editMessage("1", msg.id, "   "), ChatError);
  assert.throws(() => m.editMessage("1", 9999, "oi"), /não encontrada/);
  const apagada = m.deleteMessage("1", msg.id);
  assert.equal(apagada.deleted, true);
  assert.equal(apagada.text, "");
  assert.equal(resposta.replyTo.text, "Mensagem apagada");
  assert.throws(() => m.deleteMessage("1", msg.id), /já foi apagada/);
  assert.throws(() => m.editMessage("1", msg.id, "voltei"), /já foi apagada/);
  // responder a apagada cita a lápide, sem ressuscitar o texto
  const depois = m.sendMessage("2", "o que era?", Date.now(), msg.id);
  assert.equal(depois.replyTo.text, "Mensagem apagada");
});

test("mescla entre instâncias: edição/exclusão não é desfeita pela cópia velha", () => {
  const a = new ChatManager(false);
  a.join("1", "Victor", "geral", "conta-v");
  const msg = a.sendMessage("1", "versão um");
  const snapshotVelho = JSON.parse(JSON.stringify(a.snapshotHistorico()));
  a.editMessage("1", msg.id, "versão dois");
  a.mesclarHistorico(snapshotVelho); // Blob ainda tinha a versão um
  assert.equal(a.history("geral")[0].text, "versão dois");
  // e o contrário: instância atrasada recebe a edição pelo snapshot novo
  const b = new ChatManager(false);
  b.mesclarHistorico(snapshotVelho);
  b.mesclarHistorico(JSON.parse(JSON.stringify(a.snapshotHistorico())));
  assert.equal(b.history("geral")[0].text, "versão dois");
  a.deleteMessage("1", msg.id);
  b.mesclarHistorico(JSON.parse(JSON.stringify(a.snapshotHistorico())));
  assert.equal(b.history("geral")[0].deleted, true);
  assert.equal(b.history("geral")[0].text, "");
});

test("presença não repete a mesma conta com vários horários", () => {
  const m = new ChatManager(false);
  // entra e sai várias vezes (cada conexão tem id novo)
  for (let i = 0; i < 5; i++) {
    m.join(`conexao-${i}`, "Victor", "geral", "conta-v");
    m.leave(`conexao-${i}`);
  }
  let presenca = m.presence().filter((u) => u.nick === "Victor");
  assert.equal(presenca.length, 1);
  assert.equal(presenca[0].online, false);
  // voltou: continua uma linha só, agora online
  m.join("conexao-nova", "Victor", "geral", "conta-v");
  presenca = m.presence().filter((u) => u.nick === "Victor");
  assert.equal(presenca.length, 1);
  assert.equal(presenca[0].online, true);
  // outra conta com nick parecido não é engolida
  m.join("outra", "Ana", "geral", "conta-a");
  m.leave("outra");
  assert.equal(m.presence().length, 2);
});

test("PV: abre direto, só os dois entram, lista e histórico separados", () => {
  const m = new ChatManager(false);
  m.join("1", "Victor", "geral", "conta-v");
  m.join("2", "Ana", "geral", "conta-a");
  m.join("3", "Bia", "geral", "conta-b");
  const { room } = m.openDm("1", { id: "conta-a", nick: "Ana" });
  assert.ok(room.startsWith("dm:"));
  const msg = m.sendMessage("1", "oi no privado");
  assert.equal(msg.room, room);
  // Bia não entra no PV dos outros nem vê na lista dela
  assert.throws(() => m.switchRoom("3", room), /não é tua/);
  assert.equal(m.dmList("conta-b").length, 0);
  assert.equal(m.dmList("conta-a")[0].outro.nick, "Victor");
  assert.equal(m.dmList("conta-a")[0].ultimaMensagem.text, "oi no privado");
  // Ana entra no PV e vê o histórico; sala pública não lista PV
  m.switchRoom("2", room);
  assert.equal(m.history(room).length, 1);
  assert.ok(!m.roomNames().some((r) => r.startsWith("dm:")));
  assert.throws(() => m.openDm("1", { id: "conta-v", nick: "Victor" }), /contigo mesmo/);
  // snapshot/mescla preserva o PV (cold start)
  const outra = new ChatManager(false);
  outra.mesclarHistorico(JSON.parse(JSON.stringify(m.snapshotHistorico())));
  assert.equal(outra.dmList("conta-a").length, 1);
  assert.equal(outra.history(room)[0].text, "oi no privado");
});
