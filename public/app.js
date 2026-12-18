const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const params = new URLSearchParams(location.search);

let ws = null, meuNick = "";
let token = localStorage.getItem("chat-token") || "";
let modoAuth = "login";
let salaAtual = params.get("room") || "geral";
let tentativa = 0, digitandoTimer = null, ultimoTyping = 0;
let jaEntrou = false, reconectarTimer = null;
// id desta aba: na reconexão o servidor sabe que é a mesma aba (não "outra janela")
let instancia = sessionStorage.getItem("chat-instancia");
if (!instancia) {
  instancia = crypto.randomUUID?.() ?? Math.random().toString(36).slice(2);
  sessionStorage.setItem("chat-instancia", instancia);
}
const digitando = new Map();

function status(texto, off = false) {
  const el = $("#status");
  el.textContent = texto;
  el.classList.toggle("off", off);
}

function conectar() {
  // https (Vercel) exige wss:// — ws:// puro é bloqueado pelo navegador
  const protocolo = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${protocolo}://${location.host}/ws`);
  status(jaEntrou ? "● reconectando…" : "conectando…", jaEntrou);
  ws.onopen = () => {
    status("● online");
    if (token) entrar(); // sessão salva: identidade vem da conta no servidor
    else mostrarEntrada();
  };
  ws.onmessage = (ev) => tratar(JSON.parse(ev.data));
  ws.onclose = () => {
    // Caiu (ex.: função na Vercel atingiu o limite de duração): volta
    // sozinho com espera progressiva e reentra na mesma sala com o token.
    status("● offline — tentando voltar…", true);
    tentativa++;
    clearTimeout(reconectarTimer);
    reconectarTimer = setTimeout(conectar, Math.min(1000 * 2 ** tentativa, 15000));
  };
  ws.onerror = () => ws.close();
}

// voltou a rede / aba voltou ao foco: não espera o backoff, tenta já
for (const evento of ["online", "visibilitychange"]) {
  addEventListener(evento, () => {
    if (document.visibilityState === "hidden") return;
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      clearTimeout(reconectarTimer);
      conectar();
    }
  });
}

function enviar(payload) {
  if (ws?.readyState === WebSocket.OPEN) { ws.send(JSON.stringify(payload)); return true; }
  return false;
}

function entrar() {
  enviar({ type: "join", token, room: salaAtual, instancia, reconexao: jaEntrou });
}

function mostrarEntrada(erro = "") {
  $("#app").hidden = true;
  $("#entrada").hidden = false;
  $("#entrada-erro").textContent = erro;
  $("#nick").focus();
}

async function autenticar() {
  const nick = $("#nick").value.trim();
  const senha = $("#senha").value;
  const rota = modoAuth === "criar" ? "/api/auth/register" : "/api/auth/login";
  const r = await fetch(rota, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nick, senha }),
  });
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(corpo.erro || "Deu ruim, tenta de novo.");
  token = corpo.token;
  localStorage.setItem("chat-token", token);
  $("#senha").value = "";
  entrar();
}

function tratar(m) {
  switch (m.type) {
    case "welcome":
      tentativa = 0; jaEntrou = true; // só zera o backoff depois de entrar de verdade
      meuNick = m.you.nick; salaAtual = m.you.room;
      $("#minha-conta-nick").textContent = meuNick;
      $("#entrada").hidden = true; $("#app").hidden = false;
      $("#titulo-sala").textContent = "#" + salaAtual;
      renderSalas(m.rooms); renderPresenca(m.users); renderHistorico(m.history);
      $("#texto").focus();
      break;
    case "switched":
      salaAtual = m.room;
      $("#titulo-sala").textContent = "#" + salaAtual;
      renderSalas(m.rooms); renderPresenca(m.users); renderHistorico(m.history);
      break;
    case "message":
      if (m.message.room === salaAtual) {
        acrescentar(m.message);
        digitando.delete(m.message.nick); renderDigitando();
      }
      break;
    case "presence":
      renderPresenca(m.users); renderSalas(m.rooms);
      break;
    case "rooms":
      renderSalas(m.rooms);
      break;
    case "room-created":
      enviar({ type: "switch-room", room: m.room });
      break;
    case "typing":
      if (m.room === salaAtual) {
        digitando.set(m.nick, Date.now());
        renderDigitando();
        clearTimeout(digitandoTimer);
        digitandoTimer = setTimeout(() => { digitando.clear(); renderDigitando(); }, 2500);
      }
      break;
    case "error":
      if (/precisa entrar com tua conta/i.test(m.message)) {
        // sessão não vale mais nesta instância (expirou ou a instância
        // reciclou): limpa e volta pra tela de conta, sem travar no chat
        token = ""; jaEntrou = false; localStorage.removeItem("chat-token");
        mostrarEntrada(m.message);
      } else if ($("#app").hidden) {
        mostrarEntrada(m.message);
      } else { $("#digitando").textContent = "⚠ " + m.message; }
      break;
  }
}

function renderSalas(rooms) {
  $("#salas").innerHTML = rooms.map((r) =>
    `<li data-sala="${esc(r.name)}" class="${r.name === salaAtual ? "ativa" : ""}">#${esc(r.name)}<span class="qtd">${r.online} online</span></li>`).join("");
}

function renderPresenca(users) {
  $("#presenca").innerHTML = users.map((u) => `<li class="${u.online ? "" : "offline"}">
    <span class="ponto ${u.online ? "on" : "off"}"></span>${esc(u.nick)}${u.nick === meuNick ? " (você)" : ""}
    <small>${u.online ? "online em #" + esc(u.room) : "offline · visto às " + new Date(u.lastSeenAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</small></li>`).join("")
    || "<li>Ninguém por aqui ainda.</li>";
}

function bolha(m) {
  if (m.system) return `<div class="msg sistema">— ${esc(m.text)} —</div>`;
  const hora = new Date(m.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  return `<div class="msg ${m.nick === meuNick ? "minha" : ""}">
    <span class="quem">${esc(m.nick)}</span><span class="hora">${hora}</span><p>${esc(m.text)}</p></div>`;
}

function renderHistorico(history) {
  $("#mensagens").innerHTML = history.map(bolha).join("");
  rolar();
}
function acrescentar(m) {
  $("#mensagens").insertAdjacentHTML("beforeend", bolha(m));
  rolar();
}
function rolar() {
  const el = $("#mensagens");
  el.scrollTop = el.scrollHeight;
}
function renderDigitando() {
  const nomes = [...digitando.keys()].filter((n) => n !== meuNick);
  $("#digitando").textContent = nomes.length
    ? `${nomes.join(", ")} ${nomes.length > 1 ? "estão digitando" : "está digitando"}…` : "";
}

function trocarAba(modo) {
  modoAuth = modo;
  $("#aba-login").classList.toggle("ativa", modo === "login");
  $("#aba-criar").classList.toggle("ativa", modo === "criar");
  $("#entrada-titulo").textContent = modo === "criar" ? "Primeira vez no balcão?" : "Quem senta no balcão?";
  $("#entrada-botao").textContent = modo === "criar" ? "Criar conta e sentar" : "Sentar no balcão";
  $("#senha").autocomplete = modo === "criar" ? "new-password" : "current-password";
  $("#entrada-erro").textContent = "";
}
$("#aba-login").addEventListener("click", () => trocarAba("login"));
$("#aba-criar").addEventListener("click", () => trocarAba("criar"));
$("#form-entrada").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#entrada-erro").textContent = "";
  try { await autenticar(); }
  catch (err) { $("#entrada-erro").textContent = err.message; }
});
$("#sair").addEventListener("click", async () => {
  await fetch("/api/auth/logout", { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  token = ""; meuNick = "";
  localStorage.removeItem("chat-token");
  jaEntrou = false;
  ws?.close(); // reconecta sozinho e cai na tela de conta
});
$("#form-msg").addEventListener("submit", (e) => {
  e.preventDefault();
  const texto = $("#texto").value.trim();
  if (!texto) return;
  if (!enviar({ type: "message", text: texto })) {
    $("#digitando").textContent = "⚠ Sem conexão agora — teu texto ficou aí, manda de novo quando voltar.";
    return;
  }
  $("#texto").value = ""; $("#contador").textContent = "500";
});
$("#texto").addEventListener("input", (e) => {
  $("#contador").textContent = String(500 - e.target.value.length);
  const agora = Date.now();
  if (agora - ultimoTyping > 1500) { ultimoTyping = agora; enviar({ type: "typing" }); }
});
$("#salas").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-sala]");
  if (li && li.dataset.sala !== salaAtual) enviar({ type: "switch-room", room: li.dataset.sala });
});
$("#nova-sala").addEventListener("click", () => {
  const nome = prompt("Nome da sala nova (minúsculas, números e hífen):");
  if (nome) enviar({ type: "create-room", room: nome });
});

conectar();
