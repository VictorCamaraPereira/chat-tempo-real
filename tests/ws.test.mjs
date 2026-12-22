import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import { createChatServer } from "../dist/app.js";
import { ChatManager } from "../dist/chat.js";
import { AuthManager } from "../dist/auth.js";

let server, wss, base, wsBase;
const todosClientes = [];
before(async () => {
  ({ server, wss } = createChatServer(new ChatManager(false), new AuthManager(null)));
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  base = `http://127.0.0.1:${port}`;
  wsBase = `ws://127.0.0.1:${port}/ws`;
});
after(async () => {
  for (const c of todosClientes) c.ws.terminate();
  for (const ws of wss.clients) ws.terminate();
  wss.close();
  await new Promise((r) => server.close(r));
});

function cliente() {
  const ws = new WebSocket(wsBase);
  todosClientes.push({ ws });
  const fila = [];
  const esperas = [];
  ws.on("message", (data) => {
    const m = JSON.parse(data.toString());
    const idx = esperas.findIndex((e) => e.tipo === m.type && e.pred(m));
    if (idx >= 0) esperas.splice(idx, 1)[0].resolve(m);
    else fila.push(m);
  });
  return {
    ws,
    pronto: new Promise((r) => ws.on("open", r)),
    enviar: (obj) => ws.send(JSON.stringify(obj)),
    esperar(tipo, timeout = 3000, pred = () => true) {
      const idx = fila.findIndex((m) => m.type === tipo && pred(m));
      if (idx >= 0) return Promise.resolve(fila.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout esperando ${tipo}`)), timeout);
        esperas.push({ tipo, pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
      });
    },
    fechar: () => ws.close(),
  };
}

async function registrar(nick) {
  const r = await fetch(base + "/api/auth/register", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nick, senha: "senha-de-teste-1", email: nick.toLowerCase() + "@teste.local", telefone: "(11) 99999-0020", aceitouTermos: true }),
  });
  assert.equal(r.status, 201);
  const dados = await r.json();
  if (!dados.pendenteVerificacao) return dados.token;
  const v = await fetch(base + "/api/auth/verify-email", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nick, codigo: dados.codigoDev }),
  });
  assert.equal(v.status, 200);
  return (await v.json()).token;
}

async function entrar(nick, room = "geral") {
  const token = await registrar(nick);
  const c = cliente();
  await c.pronto;
  await c.esperar("hello");
  c.enviar({ type: "join", token, room });
  const welcome = await c.esperar("welcome");
  return { c, welcome, token };
}

test("HTTP serve página, estáticos e health", async () => {
  const home = await (await fetch(base + "/")).text();
  assert.match(home, /Recado da Lanchonete/);
  assert.equal((await fetch(base + "/style.css")).status, 200);
  assert.equal((await fetch(base + "/app.js")).status, 200);
  const health = await (await fetch(base + "/api/health")).json();
  assert.equal(health.ok, true);
  assert.deepEqual(health.salas, ["geral", "dev", "games", "musica"]);
  assert.equal((await fetch(base + "/nada")).status, 404);
});

test("dois clientes na mesma sala trocam mensagem em tempo real", async () => {
  const { c: a } = await entrar("Victor");
  const { c: b, welcome } = await entrar("Ana");
  assert.equal(welcome.you.nick, "Ana");
  assert.ok(welcome.users.some((u) => u.nick === "Victor" && u.online));
  // A é avisado que Ana entrou
  const sistema = await a.esperar("message");
  assert.match(sistema.message.text, /Ana entrou/);
  a.enviar({ type: "message", text: "salve, Ana!" });
  const recebida = await b.esperar("message");
  assert.equal(recebida.message.text, "salve, Ana!");
  assert.equal(recebida.message.nick, "Victor");
  a.fechar(); b.fechar();
});

test("salas são isoladas: quem tá em dev não ouve o geral", async () => {
  const { c: a } = await entrar("Rafa", "geral");
  const { c: b } = await entrar("Bia", "dev");
  a.enviar({ type: "message", text: "só pro geral" });
  await a.esperar("message"); // eco pra quem mandou
  const ouviu = await Promise.race([
    b.esperar("message", 600).then(() => true).catch(() => false),
  ]);
  assert.equal(ouviu, false);
  a.fechar(); b.fechar();
});

test("presença: sair marca offline e avisa a sala", async () => {
  const { c: a } = await entrar("Carlos");
  const { c: b } = await entrar("Duda");
  await a.esperar("message"); // Duda entrou
  b.fechar();
  const aviso = await a.esperar("message");
  assert.match(aviso.message.text, /Duda saiu/);
  const presenca = await a.esperar("presence", 3000, (m) => m.users.some((u) => u.nick === "Duda" && !u.online));
  const duda = presenca.users.find((u) => u.nick === "Duda");
  assert.equal(duda.online, false);
  a.fechar();
});

test("digitando chega pros outros, não pra quem digita", async () => {
  const { c: a } = await entrar("Enzo");
  const { c: b } = await entrar("Fabi");
  await a.esperar("message");
  a.enviar({ type: "typing" });
  const t = await b.esperar("typing");
  assert.equal(t.nick, "Enzo");
  a.fechar(); b.fechar();
});

test("criar sala, trocar de sala e histórico", async () => {
  const { c: a } = await entrar("Gabi");
  a.enviar({ type: "create-room", room: "estudos" });
  assert.equal((await a.esperar("room-created")).room, "estudos");
  a.enviar({ type: "switch-room", room: "estudos" });
  const trocou = await a.esperar("switched");
  assert.equal(trocou.room, "estudos");
  assert.ok(trocou.history.every((m) => m.system)); // só o aviso de entrada
  a.enviar({ type: "message", text: "primeira da sala nova" });
  await a.esperar("message");
  const { welcome } = await entrar("Heitor", "estudos");
  assert.equal(welcome.history.length >= 1, true);
  assert.ok(welcome.history.some((m) => m.text === "primeira da sala nova"));
  a.fechar();
});

test("erros voltam como type=error sem derrubar a conexão", async () => {
  const c = cliente();
  await c.pronto;
  await c.esperar("hello");
  c.enviar({ type: "message", text: "oi sem entrar" });
  assert.match((await c.esperar("error")).message, /ainda não entrou/);
  c.enviar({ type: "join", nick: "Igor", room: "geral" }); // sem token não entra
  assert.match((await c.esperar("error")).message, /conta/i);
  const token = await registrar("Igor");
  c.enviar({ type: "join", token, room: "sala-fantasma" });
  assert.match((await c.esperar("error")).message, /não existe/);
  c.enviar({ type: "tipo-inventado" });
  assert.match((await c.esperar("error")).message, /desconhecido/);
  c.ws.send("{json quebrado");
  assert.match((await c.esperar("error")).message, /JSON/);
  c.enviar({ type: "ping" });
  assert.equal((await c.esperar("pong")).type, "pong");
  c.fechar();
});

test("mesma conta online em outra janela é recusada", async () => {
  const { c: a, token } = await entrar("Julia");
  const c = cliente();
  await c.pronto;
  await c.esperar("hello");
  c.enviar({ type: "join", token, room: "geral" });
  assert.match((await c.esperar("error")).message, /já está online/);
  a.fechar(); c.fechar();
});

test("responder, editar e apagar em tempo real (e só o dono mexe)", async () => {
  const { c: a } = await entrar("Kaique");
  const { c: b } = await entrar("Lara");
  await a.esperar("message"); // Lara entrou
  a.enviar({ type: "message", text: "primeira versão" });
  const original = (await b.esperar("message")).message;
  await a.esperar("message"); // eco
  // Lara responde citando
  b.enviar({ type: "message", text: "respondendo essa", replyTo: original.id });
  const resposta = (await a.esperar("message")).message;
  assert.equal(resposta.replyTo.id, original.id);
  assert.equal(resposta.replyTo.nick, "Kaique");
  await b.esperar("message");
  // Lara tenta editar/apagar a do Kaique: recusado
  b.enviar({ type: "edit-message", id: original.id, text: "invadi" });
  assert.match((await b.esperar("error")).message, /Só quem mandou/);
  b.enviar({ type: "delete-message", id: original.id });
  assert.match((await b.esperar("error")).message, /Só quem mandou/);
  // Kaique edita a dele: Lara recebe a edição ao vivo
  a.enviar({ type: "edit-message", id: original.id, text: "versão corrigida" });
  const editada = (await b.esperar("message-edited")).message;
  assert.equal(editada.text, "versão corrigida");
  assert.ok(editada.editedAt);
  await a.esperar("message-edited");
  // Kaique apaga: vira lápide pra todo mundo
  a.enviar({ type: "delete-message", id: original.id });
  const apagada = (await b.esperar("message-deleted")).message;
  assert.equal(apagada.deleted, true);
  assert.equal(apagada.text, "");
  await a.esperar("message-deleted");
  // quem entra depois vê o histórico já editado/apagado
  const { welcome } = await entrar("Mario");
  const noHistorico = welcome.history.find((m) => m.id === original.id);
  assert.equal(noHistorico.deleted, true);
  const respostaHist = welcome.history.find((m) => m.id === resposta.id);
  assert.equal(respostaHist.replyTo.text, "Mensagem apagada");
  a.fechar(); b.fechar();
});

test("PV em tempo real: abre clicando na pessoa, terceiro não ouve, aviso de não lida", async () => {
  const { c: a, welcome: wa } = await entrar("Nina");
  const { c: b, welcome: wb } = await entrar("Otavio");
  const { c: c } = await entrar("Paula");
  await a.esperar("message"); await a.esperar("message"); // Otavio e Paula entraram
  await b.esperar("message"); // Paula entrou
  a.enviar({ type: "open-dm", accountId: wb.you.accountId });
  const trocou = await a.esperar("switched");
  assert.ok(trocou.room.startsWith("dm:"));
  assert.equal(trocou.dm.participantes.length, 2);
  a.enviar({ type: "message", text: "segredo nosso" });
  await a.esperar("message");
  // Otavio (no geral) recebe aviso de PV; Paula não recebe nada do PV
  const aviso = await b.esperar("dm-message");
  assert.equal(aviso.message.text, "segredo nosso");
  assert.equal(aviso.dms[0].outro.nick, "Nina");
  const paulaOuviu = await Promise.race([
    c.esperar("dm-message", 500).then(() => true).catch(() => false),
  ]);
  assert.equal(paulaOuviu, false);
  // Paula tentando entrar no PV alheio é barrada
  c.enviar({ type: "switch-room", room: trocou.room });
  assert.match((await c.esperar("error")).message, /não é tua/);
  // Otavio abre o PV e vê o histórico
  b.enviar({ type: "open-dm", accountId: wa.you.accountId });
  const entrou = await b.esperar("switched");
  assert.ok(entrou.history.some((m) => m.text === "segredo nosso"));
  a.fechar(); b.fechar(); c.fechar();
});

test("PWA: manifest, service worker e ícones servidos", async () => {
  const manifest = await (await fetch(base + "/manifest.webmanifest")).json();
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some((i) => i.sizes === "512x512"));
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"));
  const sw = await (await fetch(base + "/sw.js")).text();
  assert.match(sw, /lanchonete-v\d+/);
  for (const icone of ["/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png"]) {
    const r = await fetch(base + icone);
    assert.equal(r.status, 200, icone);
    assert.match(r.headers.get("content-type"), /image\/png/);
  }
  const home = await (await fetch(base + "/")).text();
  assert.match(home, /rel="manifest"/);
  assert.match(home, /theme-color/);
});
