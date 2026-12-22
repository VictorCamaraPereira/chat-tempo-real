/**
 * Reconexão automática (cenário Vercel): a função atinge o limite de
 * duração e a conexão WebSocket cai sem aviso. O cliente tem que voltar
 * sozinho, reentrar na mesma sala com o token e continuar a conversa —
 * sem spam de "entrou/saiu" e sem ser barrado como "outra janela".
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";
import { createChatServer } from "../dist/app.js";
import { ChatManager } from "../dist/chat.js";
import { AuthManager, defaultDataFile } from "../dist/auth.js";

let server, wss, base, wsBase;
const abertos = [];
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

/** Cliente que imita o front: join com token+instância, reconecta no close. */
function clienteQueReconecta({ token, instancia, room = "geral" }) {
  const estado = { fila: [], esperas: [], ws: null, jaEntrou: false, fechado: false, timer: null };
  const entregar = (m) => {
    const idx = estado.esperas.findIndex((e) => e.tipo === m.type && e.pred(m));
    if (idx >= 0) estado.esperas.splice(idx, 1)[0].resolve(m);
    else estado.fila.push(m);
  };
  const conectar = () => {
    if (estado.fechado) return;
    const ws = new WebSocket(wsBase);
    abertos.push(ws);
    estado.ws = ws;
    ws.on("open", () => ws.send(JSON.stringify({
      type: "join", token, room, instancia, reconexao: estado.jaEntrou,
    })));
    ws.on("message", (data) => {
      const m = JSON.parse(data.toString());
      if (m.type === "welcome") estado.jaEntrou = true;
      entregar(m);
    });
    ws.on("close", () => { if (!estado.fechado) estado.timer = setTimeout(conectar, 50); });
    ws.on("error", () => {});
  };
  conectar();
  return {
    get ws() { return estado.ws; },
    enviar: (obj) => estado.ws.send(JSON.stringify(obj)),
    esperar(tipo, timeout = 4000, pred = () => true) {
      const idx = estado.fila.findIndex((m) => m.type === tipo && pred(m));
      if (idx >= 0) return Promise.resolve(estado.fila.splice(idx, 1)[0]);
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout esperando ${tipo}`)), timeout);
        estado.esperas.push({ tipo, pred, resolve: (m) => { clearTimeout(t); resolve(m); } });
      });
    },
    naoEsperar(tipo, pred, ms = 700) {
      return this.esperar(tipo, ms, pred).then(() => true).catch(() => false);
    },
    encerrar() { estado.fechado = true; clearTimeout(estado.timer); estado.ws?.close(); },
  };
}

// sequencial: um teste derruba todas as conexões (limite da função),
// então nada pode rodar em paralelo com ele
describe("reconexão automática", { concurrency: false }, () => {
  before(async () => {
    ({ server, wss } = createChatServer(new ChatManager(false), new AuthManager(null)));
    await new Promise((r) => server.listen(0, r));
    const port = server.address().port;
    base = `http://127.0.0.1:${port}`;
    wsBase = `ws://127.0.0.1:${port}/ws`;
  });
  after(async () => {
    for (const ws of abertos) ws.terminate();
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    await new Promise((r) => server.close(r));
  });

  test("conexão cai (limite da função): reconecta, reentra e continua a conversa", async () => {
    const tokenA = await registrar("ReconexaoA");
    const tokenB = await registrar("ReconexaoB");
    const a = clienteQueReconecta({ token: tokenA, instancia: "aba-a" });
    const b = clienteQueReconecta({ token: tokenB, instancia: "aba-b" });
    await a.esperar("welcome");
    await b.esperar("welcome");
    await a.esperar("message", 4000, (m) => /ReconexaoB entrou/.test(m.message.text));

    a.enviar({ type: "message", text: "antes da queda" });
    await b.esperar("message", 4000, (m) => m.message.text === "antes da queda");
    await a.esperar("message", 4000, (m) => m.message.text === "antes da queda");

    // simula o limite de duração da função: servidor derruba o socket do A
    for (const ws of wss.clients) {
      // derruba só quem não é o B: fecha todos menos um — na prática, o A
      // reconecta sozinho e o teste segue pelo welcome novo
      ws.terminate();
    }
    const welcome2 = await a.esperar("welcome");
    assert.equal(welcome2.reconectando, true);
    assert.equal(welcome2.you.nick, "ReconexaoA");
    assert.equal(welcome2.you.room, "geral");
    // histórico voltou junto (nada se perdeu na queda)
    assert.ok(welcome2.history.some((m) => m.text === "antes da queda"));

    // B também reconectou; espera ele voltar e confirma presença dos dois
    await b.esperar("welcome");
    const presenca = await a.esperar("presence", 4000, (m) =>
      m.users.some((u) => u.nick === "ReconexaoB" && u.online));
    assert.ok(presenca.users.some((u) => u.nick === "ReconexaoA" && u.online));

    // conversa continua depois da reconexão
    a.enviar({ type: "message", text: "voltei, mano" });
    const msg = await b.esperar("message", 4000, (m) => m.message.text === "voltei, mano");
    assert.equal(msg.message.nick, "ReconexaoA");
    a.encerrar(); b.encerrar();
  });

  test("reconexão não gera spam de 'entrou na sala' pros outros", async () => {
    const tokenA = await registrar("SemSpamA");
    const tokenB = await registrar("SemSpamB");
    const a = clienteQueReconecta({ token: tokenA, instancia: "aba-spam-a" });
    const b = clienteQueReconecta({ token: tokenB, instancia: "aba-spam-b" });
    await a.esperar("welcome");
    await b.esperar("welcome");
    await a.esperar("message", 4000, (m) => /SemSpamB entrou/.test(m.message.text));

    a.ws.terminate(); // queda só do A; ele reconecta com reconexao=true
    await a.esperar("welcome");
    const spam = await b.naoEsperar("message", (m) => /SemSpamA entrou/.test(m.message.text));
    assert.equal(spam, false);
    a.encerrar(); b.encerrar();
  });

  test("mesma aba assume a conexão velha; outra aba continua recusada", async () => {
    const token = await registrar("Takeover");
    const cru = () => {
      const ws = new WebSocket(wsBase);
      abertos.push(ws);
      const fila = [], esperas = [];
      ws.on("message", (d) => {
        const m = JSON.parse(d.toString());
        const i = esperas.findIndex((e) => e.tipo === m.type);
        if (i >= 0) esperas.splice(i, 1)[0].resolve(m); else fila.push(m);
      });
      return {
        ws,
        pronto: new Promise((r) => ws.on("open", r)),
        enviar: (o) => ws.send(JSON.stringify(o)),
        esperar(tipo) {
          const i = fila.findIndex((m) => m.type === tipo);
          if (i >= 0) return Promise.resolve(fila.splice(i, 1)[0]);
          return new Promise((resolve, reject) => {
            const t = setTimeout(() => reject(new Error("timeout " + tipo)), 4000);
            esperas.push({ tipo, resolve: (m) => { clearTimeout(t); resolve(m); } });
          });
        },
      };
    };

    const a = cru(); await a.pronto; await a.esperar("hello");
    a.enviar({ type: "join", token, room: "geral", instancia: "aba-takeover" });
    await a.esperar("welcome");

    // segunda conexão da MESMA aba (reconexão antes do servidor perceber a queda)
    const mesmaAba = cru(); await mesmaAba.pronto; await mesmaAba.esperar("hello");
    mesmaAba.enviar({ type: "join", token, room: "geral", instancia: "aba-takeover", reconexao: true });
    const welcome = await mesmaAba.esperar("welcome");
    assert.equal(welcome.you.nick, "Takeover");
    // a conexão velha foi derrubada pelo servidor
    await new Promise((r) => {
      if (a.ws.readyState === WebSocket.CLOSED) return r();
      a.ws.on("close", r);
      setTimeout(r, 2000);
    });
    assert.equal(a.ws.readyState, WebSocket.CLOSED);
    // presença sem duplicar o nick (nada de online + offline da mesma conta)
    const presenca = await mesmaAba.esperar("presence");
    assert.equal(presenca.users.filter((u) => u.nick === "Takeover").length, 1);

    // outra aba (instância diferente) segue barrada
    const outraAba = cru(); await outraAba.pronto; await outraAba.esperar("hello");
    outraAba.enviar({ type: "join", token, room: "geral", instancia: "aba-diferente" });
    assert.match((await outraAba.esperar("error")).message, /já está online/);
    mesmaAba.ws.close(); outraAba.ws.close();
  });

  test("front usa wss em https, id de aba e flag de reconexão", () => {
    const front = fs.readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
    assert.match(front, /location\.protocol === "https:" \? "wss" : "ws"/);
    assert.match(front, /sessionStorage\.getItem\("chat-instancia"\)/);
    assert.match(front, /reconexao: jaEntrou/);
  });

  test("na Vercel as contas vão pro /tmp e disco somente-leitura não quebra o registro", () => {
    process.env.VERCEL = "1";
    try {
      assert.match(defaultDataFile(), /^\/tmp\//);
    } finally {
      delete process.env.VERCEL;
    }
    // caminho impossível de gravar (um arquivo onde devia ser pasta)
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-sem-disco-"));
    fs.writeFileSync(path.join(dir, "bloqueio"), "x");
    const auth = new AuthManager(path.join(dir, "bloqueio", "contas.json"));
    const { user, token } = auth.registrar("SemDisco", "senha-forte-1");
    assert.equal(user.nick, "SemDisco");
    assert.equal(auth.autenticar(token)?.nick, "SemDisco"); // vale em memória
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
