import { test } from "node:test";
import assert from "node:assert/strict";
import { ChatManager } from "../dist/chat.js";
import { AuthManager } from "../dist/auth.js";
import { createChatServer } from "../dist/app.js";
import { createBlobAuthPersistence } from "../dist/blob-auth.js";

// Backend falso compartilhado = simula o Blob privado entre instâncias.
function fakeBackend() {
  const blobs = new Map();
  return {
    blobs,
    async listAll(prefix) { return [...blobs.keys()].filter((p) => p.startsWith(prefix)); },
    async read(p) { return blobs.get(p) ?? null; },
    async write(p, body) { blobs.set(p, body); },
    async remove(ps) { for (const p of ps) blobs.delete(p); },
  };
}

async function subir(backend) {
  const { server, wss } = createChatServer(
    new ChatManager(false), new AuthManager(null), createBlobAuthPersistence(backend),
  );
  await new Promise((r) => server.listen(0, r));
  return { server, wss, base: `http://127.0.0.1:${server.address().port}` };
}

test("conta criada numa instância loga e autentica na outra (Blob)", async () => {
  const backend = fakeBackend();
  const a = await subir(backend);
  const b = await subir(backend);
  try {
    const reg = await fetch(a.base + "/api/auth/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: "Marina", senha: "senha-forte-1", email: "marina@teste.local", telefone: "(11) 99999-0001", aceitouTermos: true }),
    });
    assert.equal(reg.status, 201);
    const regDados = await reg.json();
    const ver = await fetch(a.base + "/api/auth/verify-email", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: "Marina", codigo: regDados.codigoDev }),
    });
    assert.equal(ver.status, 200);
    const { token } = await ver.json();

    // token emitido na instância A vale na B
    const me = await fetch(b.base + "/api/auth/me", { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(me.status, 200);
    assert.equal((await me.json()).user.nick, "Marina");

    // login na B com a senha certa; errada continua recusada
    const login = await fetch(b.base + "/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: "Marina", senha: "senha-forte-1", email: "marina@teste.local" }),
    });
    assert.equal(login.status, 200);
    const errado = await fetch(b.base + "/api/auth/login", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: "Marina", senha: "senha-errada-1" }),
    });
    assert.equal(errado.status, 400);

    // nick duplicado na outra instância é recusado
    const dup = await fetch(b.base + "/api/auth/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: "marina", senha: "outra-senha-12", email: "outra@teste.local", telefone: "(11) 99999-0002", aceitouTermos: true }),
    });
    assert.equal(dup.status, 400);

    // logout na B invalida o token também na A
    const { token: tokenB } = await login.clone().json().catch(() => ({}));
    await fetch(b.base + "/api/auth/logout", {
      method: "POST", headers: { Authorization: `Bearer ${token}` },
    });
    const depois = await fetch(a.base + "/api/auth/me", { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(depois.status, 401);
    void tokenB;
  } finally {
    for (const s of [a, b]) {
      for (const ws of s.wss.clients) ws.terminate();
      s.wss.close();
      await new Promise((r) => s.server.close(r));
    }
  }
});

test("histórico e sala criada sobrevivem à troca de instância (Blob)", async () => {
  const backend = fakeBackend();
  const a = await subir(backend);
  try {
    const reg = await fetch(a.base + "/api/auth/register", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: "Rafa", senha: "senha-forte-2", email: "rafa@teste.local", telefone: "(11) 99999-0003", aceitouTermos: true }),
    });
    const regDados = await reg.json();
    const ver = await fetch(a.base + "/api/auth/verify-email", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: "Rafa", codigo: regDados.codigoDev }),
    });
    const { token } = await ver.json();
    const { default: WebSocket } = await import("ws");
    const ws = new WebSocket(a.base.replace("http", "ws") + "/ws");
    const fila = [];
    const esperas = [];
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      const i = esperas.findIndex((e) => e.tipo === m.type);
      if (i >= 0) esperas.splice(i, 1)[0].resolve(m); else fila.push(m);
    });
    const esperar = (tipo) => {
      const i = fila.findIndex((m) => m.type === tipo);
      if (i >= 0) return Promise.resolve(fila.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        esperas.push({ tipo, resolve });
        setTimeout(() => reject(new Error("timeout " + tipo)), 4000);
      });
    };
    await new Promise((r) => ws.on("open", r));
    ws.send(JSON.stringify({ type: "join", token, room: "geral", instancia: "aba-1" }));
    await esperar("welcome");
    ws.send(JSON.stringify({ type: "create-room", room: "persistida" }));
    await esperar("room-created");
    ws.send(JSON.stringify({ type: "message", text: "mensagem que tem que sobreviver ao cold start" }));
    await esperar("message");
    // dá tempo do salvarHistorico (await no servidor após o broadcast)
    await new Promise((r) => setTimeout(r, 300));
    ws.terminate();
    assert.ok(backend.blobs.has("chat/historico.json"), "historico.json tinha que estar no Blob");

    // "cold start": instância nova, mesmo Blob — login + histórico + sala
    const b = await subir(backend);
    try {
      const login = await fetch(b.base + "/api/auth/login", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nick: "Rafa", senha: "senha-forte-2" }),
      });
      assert.equal(login.status, 200);
      // salvar() do auth não pode apagar o historico.json
      assert.ok(backend.blobs.has("chat/historico.json"));
      const { token: tokenB } = await login.json();
      const ws2 = new WebSocket(b.base.replace("http", "ws") + "/ws");
      const welcome = new Promise((resolve, reject) => {
        ws2.on("message", (d) => {
          const m = JSON.parse(d.toString());
          if (m.type === "welcome") resolve(m);
          if (m.type === "error") reject(new Error(m.message));
        });
        setTimeout(() => reject(new Error("timeout welcome")), 4000);
      });
      await new Promise((r) => ws2.on("open", r));
      ws2.send(JSON.stringify({ type: "join", token: tokenB, room: "geral", instancia: "aba-2" }));
      const w = await welcome;
      assert.ok(w.history.some((m) => m.text.includes("sobreviver ao cold start")),
        "histórico da outra instância tinha que vir no welcome");
      assert.ok(w.rooms.some((r) => r.name === "persistida"), "sala criada tinha que persistir");
      ws2.terminate();
    } finally {
      for (const wsx of b.wss.clients) wsx.terminate();
      b.wss.close();
      await new Promise((r) => b.server.close(r));
    }
  } finally {
    for (const wsx of a.wss.clients) wsx.terminate();
    a.wss.close();
    await new Promise((r) => a.server.close(r));
  }
});

test("limpeza única apaga contas/sessões/salas/mensagens e não repete", async () => {
  const backend = fakeBackend();
  backend.blobs.set("chat/contas/teste.json", JSON.stringify({ id: "1", nick: "Teste", salt: "00", hash: "00", criadoEm: "2026-12-18T00:00:00.000Z" }));
  backend.blobs.set("chat/sessoes/abc.json", JSON.stringify({ tokenHash: "abc", contaId: "1", expiraEm: Date.now() + 100000 }));
  backend.blobs.set("chat/historico.json", JSON.stringify({
    salas: {
      geral: [{ id: 1, room: "geral", nick: "Bia", text: "oi", at: "2026-12-18T00:00:00.000Z" }],
      "qa-teste-689950": [{ id: 2, room: "qa-teste-689950", nick: "Teste", text: "x", at: "2026-12-18T00:00:00.000Z" }],
    },
    nextId: 3,
  }));
  const persistence = createBlobAuthPersistence(backend);
  const auth = new AuthManager(null);
  const manager = new ChatManager(true); // com seed demo, pra provar o reset
  const relatorio = await persistence.limparUmaVez(auth, manager);
  assert.equal(relatorio.contasApagadas, 1);
  assert.equal(relatorio.sessoesApagadas, 1);
  assert.deepEqual(relatorio.salasApagadas.sort(), ["geral", "qa-teste-689950"]);
  assert.equal(relatorio.mensagensApagadas, 2);
  assert.equal(relatorio.blobsRestantes, 0);
  assert.deepEqual([...backend.blobs.keys()], ["chat-meta/limpeza-2026-12-21.json"]);
  assert.deepEqual(manager.roomNames(), ["geral", "dev", "games", "musica"]);
  assert.equal(manager.history("geral").length, 0);
  assert.equal(auth.totalContas(), 0);

  // dado criado DEPOIS da limpeza não é apagado numa segunda chamada
  backend.blobs.set("chat/contas/nova.json", JSON.stringify({ id: "2", nick: "Nova", salt: "00", hash: "00", criadoEm: "2026-12-21T00:00:00.000Z" }));
  const deNovo = await persistence.limparUmaVez(auth, manager);
  assert.equal(deNovo.feitaEm, relatorio.feitaEm);
  assert.ok(backend.blobs.has("chat/contas/nova.json"));
});
