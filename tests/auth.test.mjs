import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { AuthManager, AuthError } from "../dist/auth.js";
import { createChatServer } from "../dist/app.js";
import { ChatManager } from "../dist/chat.js";

test("registrar cria conta, abre sessão e o token resolve pra conta", () => {
  const auth = new AuthManager(null);
  const { user, token } = auth.registrar("Victor", "senha-forte-1");
  assert.equal(user.nick, "Victor");
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.deepEqual(auth.autenticar(token), user);
  assert.equal(auth.autenticar("token-inventado"), null);
  assert.equal(auth.autenticar(undefined), null);
});

test("senha nunca fica em texto puro no arquivo (scrypt + salt)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-auth-"));
  const arquivo = path.join(dir, "contas.json");
  const auth = new AuthManager(arquivo);
  const { token } = auth.registrar("Victor", "senha-forte-1");
  auth.registrar("Ana", "senha-forte-1"); // mesma senha, salt diferente
  const bruto = fs.readFileSync(arquivo, "utf8");
  assert.ok(!bruto.includes("senha-forte-1"), "senha vazou pro disco");
  assert.ok(!bruto.includes(token), "token puro vazou pro disco (só o hash pode ficar)");
  const dados = JSON.parse(bruto);
  assert.match(dados.contas[0].salt, /^[0-9a-f]{32}$/);
  assert.match(dados.contas[0].hash, /^[0-9a-f]{128}$/);
  assert.notEqual(dados.contas[0].hash, dados.contas[1].hash);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("apelido registrado não pode ser roubado: duplicado e senha errada barrados", () => {
  const auth = new AuthManager(null);
  auth.registrar("Victor", "senha-forte-1");
  assert.throws(() => auth.registrar("victor", "outra-senha-22"), /já tem conta/);
  assert.throws(() => auth.login("Victor", "senha-errada-9"), /não conferem/);
  assert.throws(() => auth.login("Fantasma", "senha-forte-1"), /não conferem/);
  // conta antiga sem e-mail/telefone: login barra pedindo atualização
  assert.throws(() => auth.login("VICTOR", "senha-forte-1"), /Atualização cadastral/);
  const atual = auth.atualizarCadastro("Victor", "senha-forte-1", "victor@teste.local", "(11) 99999-0001", "email", true);
  assert.equal(atual.pendenteVerificacao, true);
  auth.verificarEmail("Victor", atual.codigo);
  const { user } = auth.login("VICTOR", "senha-forte-1"); // nick sem caixa, identidade preservada
  assert.equal(user.nick, "Victor");
});

test("validação: senha curta e apelido inválido recusados", () => {
  const auth = new AuthManager(null);
  assert.throws(() => auth.registrar("Victor", "curta"), AuthError);
  assert.throws(() => auth.registrar("x", "senha-forte-1"), /Apelido/);
  assert.throws(() => auth.registrar("<script>", "senha-forte-1"), /Apelido/);
});

test("logout mata a sessão e sessão expirada não autentica", () => {
  const auth = new AuthManager(null);
  const { token } = auth.registrar("Victor", "senha-forte-1");
  const daqui8Dias = Date.now() + 8 * 24 * 60 * 60 * 1000;
  assert.equal(auth.autenticar(token, daqui8Dias), null);
  const atual = auth.atualizarCadastro("Victor", "senha-forte-1", "victor@teste.local", "(11) 99999-0001", "telefone", true);
  assert.equal(atual.canal, "telefone");
  const { token: token2 } = auth.verificarEmail("Victor", atual.codigo);
  auth.logout(token2);
  assert.equal(auth.autenticar(token2), null);
});

test("contas e sessões sobrevivem a reiniciar o servidor (arquivo local)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-auth-"));
  const arquivo = path.join(dir, "contas.json");
  const { token } = new AuthManager(arquivo).registrar("Victor", "senha-forte-1");
  const depois = new AuthManager(arquivo); // "reiniciou"
  assert.equal(depois.autenticar(token)?.nick, "Victor");
  assert.throws(() => depois.login("Victor", "senha-forte-1"), /Atualização cadastral/);
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- integração HTTP + WebSocket ----------
let server, wss, base, wsBase;
const clientes = [];
before(async () => {
  ({ server, wss } = createChatServer(new ChatManager(false), new AuthManager(null)));
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}/ws`;
});
after(async () => {
  for (const ws of clientes) ws.terminate();
  for (const ws of wss.clients) ws.terminate();
  wss.close();
  await new Promise((r) => server.close(r));
});

async function post(rota, corpo, token) {
  const r = await fetch(base + rota, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(corpo),
  });
  return { status: r.status, corpo: await r.json() };
}

function conectarWs() {
  const ws = new WebSocket(wsBase);
  clientes.push(ws);
  const fila = [], esperas = [];
  ws.on("message", (data) => {
    const m = JSON.parse(data.toString());
    const idx = esperas.findIndex((e) => e.tipo === m.type);
    if (idx >= 0) esperas.splice(idx, 1)[0].resolve(m);
    else fila.push(m);
  });
  return {
    ws,
    pronto: new Promise((r) => ws.on("open", r)),
    enviar: (o) => ws.send(JSON.stringify(o)),
    esperar(tipo) {
      const idx = fila.findIndex((m) => m.type === tipo);
      if (idx >= 0) return Promise.resolve(fila.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout ${tipo}`)), 3000);
        esperas.push({ tipo, resolve: (m) => { clearTimeout(t); resolve(m); } });
      });
    },
  };
}

test("HTTP: register/login/me/logout com status certos", async () => {
  const semEmail = await post("/api/auth/register", { nick: "SemEmail", senha: "senha-forte-1" });
  assert.equal(semEmail.status, 400);
  const reg0 = await post("/api/auth/register", { nick: "Marina", senha: "senha-forte-1", email: "marina@teste.local", telefone: "(11) 99999-0001", aceitouTermos: true });
  assert.equal(reg0.status, 201);
  assert.equal(reg0.corpo.pendenteVerificacao, true);
  assert.equal(reg0.corpo.token, undefined);
  // sem verificar, login é barrado
  const barrado = await post("/api/auth/login", { nick: "Marina", senha: "senha-forte-1" });
  assert.equal(barrado.status, 400);
  assert.equal(barrado.corpo.codigo, "email-nao-verificado");
  const codigoErrado = await post("/api/auth/verify-email", { nick: "Marina", codigo: "000000" === reg0.corpo.codigoDev ? "111111" : "000000" });
  assert.equal(codigoErrado.status, 400);
  const reg = await post("/api/auth/verify-email", { nick: "Marina", codigo: reg0.corpo.codigoDev });
  assert.equal(reg.status, 200);
  assert.equal(reg.corpo.user.nick, "Marina");
  assert.equal(reg.corpo.user.cadastroCompleto, true);

  const dup = await post("/api/auth/register", { nick: "marina", senha: "outra-senha-22", email: "outra@teste.local", telefone: "(11) 99999-0002", aceitouTermos: true });
  assert.equal(dup.status, 400);

  const errado = await post("/api/auth/login", { nick: "Marina", senha: "senha-errada-9" });
  assert.equal(errado.status, 400);

  const me = await fetch(base + "/api/auth/me", { headers: { Authorization: `Bearer ${reg.corpo.token}` } });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.nick, "Marina");

  const semToken = await fetch(base + "/api/auth/me");
  assert.equal(semToken.status, 401);

  await post("/api/auth/logout", {}, reg.corpo.token);
  const depois = await fetch(base + "/api/auth/me", { headers: { Authorization: `Bearer ${reg.corpo.token}` } });
  assert.equal(depois.status, 401);
});

test("WS: sem token não entra; com token, identidade é a da conta (nick forjado ignorado)", async () => {
  async function registrarVerificado(nick) {
    const r0 = await post("/api/auth/register", { nick, senha: "senha-forte-1", email: nick.toLowerCase() + "@teste.local", telefone: "(11) 99999-0010", aceitouTermos: true });
    return post("/api/auth/verify-email", { nick, codigo: r0.corpo.codigoDev });
  }
  const dono = await registrarVerificado("DonoDoNick");
  const impostor = await registrarVerificado("Impostor");

  const c1 = conectarWs();
  await c1.pronto; await c1.esperar("hello");
  c1.enviar({ type: "join", nick: "DonoDoNick", room: "geral" }); // sem token
  assert.match((await c1.esperar("error")).message, /conta/i);
  c1.ws.close();

  const c2 = conectarWs();
  await c2.pronto; await c2.esperar("hello");
  // token do Impostor tentando se passar por DonoDoNick: entra como Impostor
  c2.enviar({ type: "join", token: impostor.corpo.token, nick: "DonoDoNick", room: "geral" });
  const welcome = await c2.esperar("welcome");
  assert.equal(welcome.you.nick, "Impostor");
  assert.equal(welcome.you.accountId, impostor.corpo.user.id);
  c2.enviar({ type: "message", text: "sou eu, confia" });
  const msg = await c2.esperar("message");
  assert.equal(msg.message.nick, "Impostor");
  assert.equal(msg.message.accountId, impostor.corpo.user.id);
  assert.notEqual(msg.message.accountId, dono.corpo.user.id);
  c2.ws.close();
});

test("corpo JSON não-objeto é 400, nunca 500 (HTTP e WS)", async () => {
  for (const corpo of ["null", "[]", '"texto"', "42"]) {
    const r = await fetch(base + "/api/auth/register", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: corpo,
    });
    assert.equal(r.status, 400);
  }
  const c = conectarWs();
  await c.pronto; await c.esperar("hello");
  c.ws.send("null");
  assert.match((await c.esperar("error")).message, /objeto JSON/);
  c.ws.close();
});

test("termos/maior de 18 e canal de verificação são obrigatórios", () => {
  const auth = new AuthManager(null);
  assert.throws(
    () => auth.registrar("Novo", "senha-forte-1", "novo@teste.local", "(11) 99999-0001", "email", false),
    /termos.*maior de 18/);
  const porTelefone = auth.registrar("Novo", "senha-forte-1", "novo@teste.local", "(11) 99999-0001", "telefone", true);
  assert.equal(porTelefone.canal, "telefone");
  assert.equal(porTelefone.pendenteVerificacao, true);
  assert.throws(() => auth.login("Novo", "senha-forte-1"), /verificar teu e-mail/);
  const { user } = auth.verificarEmail("Novo", porTelefone.codigo);
  assert.equal(user.cadastroCompleto, true);
  assert.equal(auth.login("Novo", "senha-forte-1").user.nick, "Novo");
  // telefone inválido e e-mail inválido barrados
  assert.throws(() => auth.registrar("Outro", "senha-forte-1", "sem-arroba", "(11) 99999-0001", "email", true), /E-mail inválido/);
  assert.throws(() => auth.registrar("Outro", "senha-forte-1", "o@teste.local", "123", "email", true), /Telefone inválido/);
});

test("foto de perfil: valida formato/tamanho e aparece no perfil público", () => {
  const auth = new AuthManager(null);
  const reg = auth.registrar("Foto", "senha-forte-1", "foto@teste.local", "(11) 99999-0001", "email", true);
  const { token } = auth.verificarEmail("Foto", reg.codigo);
  const png1px = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=";
  const user = auth.atualizarAvatar(token, png1px);
  assert.equal(user.avatar, png1px);
  assert.equal(auth.perfilPublico(user.id).avatar, png1px);
  assert.equal(auth.perfilPublico(user.id).email, undefined); // e-mail não vaza pros outros
  assert.throws(() => auth.atualizarAvatar(token, "data:text/html;base64,PHNjcmlwdD4="), /Foto inválida/);
  assert.throws(() => auth.atualizarAvatar(token, "data:image/png;base64," + "A".repeat(130000)), /grande demais/);
  assert.equal(auth.atualizarAvatar(token, null).avatar, undefined);
});
