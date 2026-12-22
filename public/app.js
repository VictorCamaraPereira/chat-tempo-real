const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const params = new URLSearchParams(location.search);

let ws = null, meuNick = "", minhaContaId = "", meuAvatar = null;
let conversas = []; // PVs [{room, outro, ultimaMensagem}]
const naoLidas = new Map(); // room -> quantidade
let nickPendenteCodigo = "";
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
// mensagens da sala atual por id (pra responder/editar/apagar sem reler o DOM)
const mensagensPorId = new Map();
let respondendoA = null; // {id, nick, text}
let editandoId = null;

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
      $("#form-codigo").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#codigo-erro").textContent = "";
  try { await verificarCodigo(); }
  catch (err) { $("#codigo-erro").textContent = err.message; }
});
$("#reenviar-codigo").addEventListener("click", async () => {
  $("#codigo-erro").textContent = "";
  try {
    const r = await fetch("/api/auth/resend-code", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: nickPendenteCodigo }),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(dados.erro || "Deu ruim, tenta de novo.");
    if (dados.codigoDev) $("#codigo").value = dados.codigoDev;
    $("#codigo-sub").textContent = dados.codigoEnviado === false && dados.aviso ? dados.aviso
    : dados.canalConfigurado === false
      ? `O envio por ${dados.canal === "telefone" ? "SMS" : "e-mail"} ainda não foi configurado neste servidor — avisa o dono pra configurar e pede pra reenviar.`
      : `Código novo enviado pro teu ${dados.canal === "telefone" ? "telefone por SMS" : "e-mail"}. Vale 15 minutos.`;
  } catch (err) { $("#codigo-erro").textContent = err.message; }
});
$("#voltar-entrada").addEventListener("click", () => mostrarEntrada());
$("#ver-termos").addEventListener("click", () => $("#dialogo-termos").showModal());
$("#fechar-termos").addEventListener("click", () => $("#dialogo-termos").close());
$("#atualizar-voltar").addEventListener("click", () => mostrarEntrada());
$("#form-atualizar").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#atualizar-erro").textContent = "";
  try {
    const r = await fetch("/api/auth/atualizar-cadastro", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        nick: nickPendenteCodigo, senha: senhaPendenteAtualizar,
        email: $("#atualizar-email").value.trim(),
        telefone: $("#atualizar-telefone").value.trim(),
        canal: document.querySelector('input[name="canal-atualizar"]:checked')?.value ?? "email",
        aceitouTermos: $("#atualizar-aceitou-termos").checked,
      }),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(dados.erro || "Deu ruim, tenta de novo.");
    senhaPendenteAtualizar = "";
    if (dados.pendenteVerificacao) { mostrarCodigo(nickPendenteCodigo, dados); return; }
    token = dados.token;
    localStorage.setItem("chat-token", token);
    entrar();
  } catch (err) { $("#atualizar-erro").textContent = err.message; }
});

// foto de perfil: escolhe, reduz pra 256px no navegador e sobe
$("#minha-foto").addEventListener("click", () => $("#arquivo-foto").click());
$("#arquivo-foto").addEventListener("change", async (e) => {
  const arquivo = e.target.files?.[0];
  e.target.value = "";
  if (!arquivo) return;
  try {
    const bitmap = await createImageBitmap(arquivo);
    const lado = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    canvas.getContext("2d").drawImage(bitmap,
      (bitmap.width - lado) / 2, (bitmap.height - lado) / 2, lado, lado, 0, 0, 256, 256);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
    const r = await fetch("/api/auth/avatar", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ avatar: dataUrl }),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(dados.erro || "Não consegui salvar a foto.");
    meuAvatar = dados.user.avatar ?? null;
    renderMinhaFoto();
  } catch (err) {
    $("#digitando").textContent = "⚠ " + err.message;
  }
});

// clicar na foto/nome de alguém abre o PV; clicar numa conversa também
document.addEventListener("click", (e) => {
  const alvo = e.target.closest("[data-abrir-pv]");
  if (alvo) { abrirPv(alvo.dataset.abrirPv); return; }
  const conversa = e.target.closest("#conversas li[data-pv]");
  if (conversa && conversa.dataset.pv !== salaAtual)
    enviar({ type: "switch-room", room: conversa.dataset.pv });
});

// PWA: service worker + botão instalar
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(() => {});
let promptInstalar = null;
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  promptInstalar = e;
  $("#instalar").hidden = false;
});
$("#instalar").addEventListener("click", async () => {
  if (!promptInstalar) return;
  promptInstalar.prompt();
  await promptInstalar.userChoice.catch(() => {});
  promptInstalar = null;
  $("#instalar").hidden = true;
});
addEventListener("appinstalled", () => { $("#instalar").hidden = true; });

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
  $("#form-entrada").hidden = false;
  $("#form-codigo").hidden = true;
  $("#form-atualizar").hidden = true;
  $("#entrada-erro").textContent = erro;
  $("#nick").focus();
}

async function autenticar() {
  const nick = $("#nick").value.trim();
  const senha = $("#senha").value;
  const rota = modoAuth === "criar" ? "/api/auth/register" : "/api/auth/login";
  const corpo = modoAuth === "criar"
    ? { nick, senha, email: $("#email").value.trim(), telefone: $("#telefone").value.trim(),
        canal: document.querySelector('input[name="canal"]:checked')?.value ?? "email",
        aceitouTermos: $("#aceitou-termos").checked }
    : { nick, senha };
  const r = await fetch(rota, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(corpo),
  });
  const dados = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (dados.codigo === "email-nao-verificado") { mostrarCodigo(nick); return; }
    if (dados.codigo === "atualizacao-cadastral") { mostrarAtualizar(nick, senha); return; }
    throw new Error(dados.erro || "Deu ruim, tenta de novo.");
  }
  $("#senha").value = "";
  if (dados.pendenteVerificacao) {
    mostrarCodigo(nick, dados);
    return;
  }
  token = dados.token;
  localStorage.setItem("chat-token", token);
  entrar();
}

let senhaPendenteAtualizar = "";
function mostrarAtualizar(nick, senha) {
  nickPendenteCodigo = nick;
  senhaPendenteAtualizar = senha;
  $("#form-entrada").hidden = true;
  $("#form-codigo").hidden = true;
  $("#form-atualizar").hidden = false;
  $("#atualizar-erro").textContent = "";
  $("#atualizar-email").focus();
}
function mostrarCodigo(nick, dados = {}) {
  nickPendenteCodigo = nick;
  $("#form-entrada").hidden = true;
  $("#form-atualizar").hidden = true;
  $("#form-codigo").hidden = false;
  $("#codigo-erro").textContent = "";
  const canal = dados.canal ?? "email";
  $("#codigo-sub").textContent = dados.codigoEnviado === false && dados.aviso ? dados.aviso
    : dados.canalConfigurado === false
    ? `Conta criada! Mas o envio por ${canal === "telefone" ? "SMS" : "e-mail"} ainda não foi configurado neste servidor — avisa o dono pra ligar ${canal === "telefone" ? "o Twilio (TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM)" : "o Resend (RESEND_API_KEY + EMAIL_FROM)"} e pede pra reenviar o código.`
    : `Te mandamos um código de 6 números pro teu ${canal === "telefone" ? "telefone por SMS" : "e-mail"}. Digita ele aqui pra ativar a conta (vale 15 minutos).`;
  $("#codigo").value = dados.codigoDev ?? "";
  $("#codigo").focus();
}

async function verificarCodigo() {
  const r = await fetch("/api/auth/verify-email", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ nick: nickPendenteCodigo, codigo: $("#codigo").value.trim() }),
  });
  const dados = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(dados.erro || "Deu ruim, tenta de novo.");
  token = dados.token;
  localStorage.setItem("chat-token", token);
  $("#form-codigo").hidden = true;
  $("#form-entrada").hidden = false;
  entrar();
}

function tratar(m) {
  switch (m.type) {
    case "welcome":
      tentativa = 0; jaEntrou = true; // só zera o backoff depois de entrar de verdade
      meuNick = m.you.nick; minhaContaId = m.you.accountId; meuAvatar = m.you.avatar ?? null;
      salaAtual = m.you.room;
      $("#minha-conta-nick").textContent = meuNick;
      renderMinhaFoto();
      $("#entrada").hidden = true; $("#app").hidden = false;
      $("#titulo-sala").textContent = tituloDaSala();
      conversas = m.dms ?? [];
      renderSalas(m.rooms); renderPresenca(m.users); renderConversas(); renderHistorico(m.history);
      $("#texto").focus();
      break;
    case "switched":
      salaAtual = m.room;
      naoLidas.delete(m.room);
      if (m.dms) conversas = m.dms;
      $("#titulo-sala").textContent = tituloDaSala(m.dm);
      renderSalas(m.rooms); renderPresenca(m.users); renderConversas(); renderHistorico(m.history);
      break;
    case "dm-message":
      if (m.dms) conversas = m.dms;
      if (m.room !== salaAtual) naoLidas.set(m.room, (naoLidas.get(m.room) ?? 0) + 1);
      renderConversas();
      break;
    case "message":
      if (m.message.room === salaAtual) {
        acrescentar(m.message);
        digitando.delete(m.message.nick); renderDigitando();
      }
      break;
    case "message-edited":
    case "message-deleted":
      if (m.message.room === salaAtual) atualizarBolha(m.message);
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

function avatarHtml(nick, avatar, accountId) {
  const dentro = avatar
    ? `<img src="${esc(avatar)}" alt="">`
    : esc((nick ?? "?").trim().charAt(0).toUpperCase());
  const clicavel = accountId && accountId !== minhaContaId;
  return clicavel
    ? `<button type="button" class="avatar" data-abrir-pv="${esc(accountId)}" title="Conversar no privado com ${esc(nick)}">${dentro}</button>`
    : `<span class="avatar">${dentro}</span>`;
}
function renderMinhaFoto() {
  $("#minha-foto").innerHTML = meuAvatar
    ? `<img src="${esc(meuAvatar)}" alt="">`
    : esc((meuNick ?? "?").trim().charAt(0).toUpperCase());
  $("#minha-foto").className = "avatar";
}
function tituloDaSala(dm) {
  if (!salaAtual.startsWith("dm:")) return "#" + salaAtual;
  const conversa = conversas.find((c) => c.room === salaAtual);
  const outro = conversa?.outro
    ?? dm?.participantes?.find((p) => p.id !== minhaContaId);
  return outro ? "💬 " + outro.nick : "💬 conversa privada";
}
function renderConversas() {
  $("#conversas").innerHTML = conversas.length
    ? conversas.map((c) => `<li data-pv="${esc(c.room)}" class="${c.room === salaAtual ? "ativa" : ""}">
        ${avatarHtml(c.outro.nick, c.outro.avatar, null)}
        <span class="info"><span class="nome">${esc(c.outro.nick)}</span>
        <span class="ultima">${c.ultimaMensagem ? esc(c.ultimaMensagem.text) : "começa a conversa…"}</span></span>
        ${naoLidas.get(c.room) ? `<span class="nao-lida">${naoLidas.get(c.room)}</span>` : ""}
      </li>`).join("")
    : `<li class="vazio">Nenhum PV ainda — toca numa pessoa em "Quem tá por aqui".</li>`;
}
function abrirPv(accountId) {
  if (!accountId || accountId === minhaContaId) return;
  enviar({ type: "open-dm", accountId });
}
function renderSalas(rooms) {
  $("#salas").innerHTML = rooms.map((r) =>
    `<li data-sala="${esc(r.name)}" class="${r.name === salaAtual ? "ativa" : ""}">#${esc(r.name)}<span class="qtd">${r.online} online</span></li>`).join("");
}

function renderPresenca(users) {
  // uma linha por conta: se vier repetida, online vence / horário mais novo
  const porConta = new Map();
  for (const u of users) {
    const chave = u.accountId ?? `nick:${u.nick.toLowerCase()}`;
    const atual = porConta.get(chave);
    if (!atual || (u.online && !atual.online)
        || (u.online === atual.online && u.lastSeenAt > atual.lastSeenAt))
      porConta.set(chave, u);
  }
  users = [...porConta.values()];
  $("#presenca").innerHTML = users.map((u) => `<li class="${u.online ? "" : "offline"}" ${u.accountId && u.accountId !== minhaContaId ? `data-abrir-pv="${esc(u.accountId)}" title="Conversar no privado com ${esc(u.nick)}"` : ""}>
    ${avatarHtml(u.nick, u.avatar, null)}
    <span class="info"><span class="ponto ${u.online ? "on" : "off"}"></span>${esc(u.nick)}${u.nick === meuNick ? " (você)" : ""}
    <small>${u.online ? "online" + (u.room.startsWith("dm:") ? " · no privado" : " em #" + esc(u.room)) : "offline · visto às " + new Date(u.lastSeenAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</small></span></li>`).join("")
    || "<li>Ninguém por aqui ainda.</li>";
}

function bolha(m) {
  if (m.system) return `<div class="msg sistema" data-id="${m.id}">— ${esc(m.text)} —</div>`;
  const hora = new Date(m.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  const minha = m.nick === meuNick;
  if (m.deleted)
    return `<div class="msg apagada ${minha ? "minha" : ""}" data-id="${m.id}">
      <span class="quem">${esc(m.nick)}</span><span class="hora">${hora}</span><p>🚫 Mensagem apagada</p></div>`;
  const citacao = m.replyTo
    ? `<button type="button" class="resposta-de" data-ir-para="${m.replyTo.id}"><b>${esc(m.replyTo.nick)}</b>${esc(m.replyTo.text)}</button>`
    : "";
  const acoes = `<div class="acoes">
      <button type="button" data-acao="responder" data-id="${m.id}">↩ responder</button>
      ${minha ? `<button type="button" data-acao="editar" data-id="${m.id}">✏️ editar</button>
      <button type="button" data-acao="apagar" data-id="${m.id}">🗑 apagar</button>` : ""}
    </div>`;
  return `<div class="msg ${minha ? "minha" : ""}" data-id="${m.id}">
    <div class="cabeca">${avatarHtml(m.nick, m.avatar, m.accountId)}
    <span class="quem" ${m.accountId && m.accountId !== minhaContaId ? `data-abrir-pv="${esc(m.accountId)}" title="Conversar no privado com ${esc(m.nick)}"` : ""}>${esc(m.nick)}</span><span class="hora">${hora}</span>${m.editedAt ? `<span class="editada">(editada)</span>` : ""}</div>
    ${citacao}<p>${esc(m.text)}</p>${acoes}</div>`;
}

function renderHistorico(history) {
  mensagensPorId.clear();
  for (const m of history) mensagensPorId.set(m.id, m);
  cancelarContexto();
  $("#mensagens").innerHTML = history.map(bolha).join("");
  rolar(true);
}
function acrescentar(m) {
  const el = $("#mensagens");
  const estavaNoFim = pertoDoFim();
  mensagensPorId.set(m.id, m);
  el.insertAdjacentHTML("beforeend", bolha(m));
  // minha mensagem sempre desce; a dos outros desce se eu já estava no
  // fim — se tô lendo o histórico, aparece o botão de mensagens novas
  if (m.nick === meuNick || estavaNoFim) rolar();
  else $("#novas-msgs").hidden = false;
}
function atualizarBolha(m) {
  mensagensPorId.set(m.id, m);
  const antiga = document.querySelector(`.msg[data-id="${m.id}"]`);
  if (!antiga) return;
  const tmp = document.createElement("div");
  tmp.innerHTML = bolha(m);
  antiga.replaceWith(tmp.firstElementChild);
  // respostas citando ela acompanham o texto novo / a exclusão
  for (const outra of mensagensPorId.values()) {
    if (outra.replyTo?.id !== m.id) continue;
    outra.replyTo.text = m.deleted ? "Mensagem apagada" : m.text.slice(0, 160);
    const elOutra = document.querySelector(`.msg[data-id="${outra.id}"]`);
    if (elOutra) {
      const t = document.createElement("div");
      t.innerHTML = bolha(outra);
      elOutra.replaceWith(t.firstElementChild);
    }
  }
  if (editandoId === m.id && m.deleted) cancelarContexto();
}
function pertoDoFim() {
  const el = $("#mensagens");
  return el.scrollHeight - el.scrollTop - el.clientHeight < 140;
}
function rolar(instantaneo = false) {
  const el = $("#mensagens");
  $("#novas-msgs").hidden = true;
  // dois frames: espera o layout assentar (fonte/altura da bolha) pra
  // descer até o fim de verdade, não até onde o fim estava antes
  requestAnimationFrame(() => requestAnimationFrame(() => {
    el.scrollTo({ top: el.scrollHeight, behavior: instantaneo ? "auto" : "smooth" });
  }));
}
$("#mensagens").addEventListener("scroll", () => {
  if (pertoDoFim()) $("#novas-msgs").hidden = true;
});
$("#novas-msgs").addEventListener("click", () => rolar());

// --- responder / editar / apagar ---
function mostrarBarraContexto(texto) {
  $("#barra-contexto-texto").textContent = texto;
  $("#barra-contexto").hidden = false;
}
function cancelarContexto() {
  respondendoA = null; editandoId = null;
  $("#barra-contexto").hidden = true;
}
function comecarResponder(m) {
  if (!m || m.system || m.deleted) return;
  editandoId = null;
  respondendoA = { id: m.id, nick: m.nick, text: m.text };
  mostrarBarraContexto(`↩ Respondendo a ${m.nick}: ${m.text.slice(0, 90)}`);
  $("#texto").focus();
}
function comecarEditar(m) {
  if (!m || m.system || m.deleted) return;
  respondendoA = null;
  editandoId = m.id;
  $("#texto").value = m.text;
  $("#contador").textContent = String(500 - m.text.length);
  mostrarBarraContexto("✏️ Editando tua mensagem — Enter salva, ✕ cancela");
  $("#texto").focus();
}
$("#barra-contexto-cancelar").addEventListener("click", () => {
  if (editandoId !== null) { $("#texto").value = ""; $("#contador").textContent = "500"; }
  cancelarContexto();
  $("#texto").focus();
});
$("#mensagens").addEventListener("click", (e) => {
  const irPara = e.target.closest("[data-ir-para]");
  if (irPara) {
    const alvo = document.querySelector(`.msg[data-id="${irPara.dataset.irPara}"]`);
    if (alvo) {
      alvo.scrollIntoView({ behavior: "smooth", block: "center" });
      alvo.classList.add("destaque");
      setTimeout(() => alvo.classList.remove("destaque"), 1600);
    }
    return;
  }
  const botao = e.target.closest("[data-acao]");
  if (!botao) return;
  const m = mensagensPorId.get(Number(botao.dataset.id));
  if (botao.dataset.acao === "responder") comecarResponder(m);
  else if (botao.dataset.acao === "editar") comecarEditar(m);
  else if (botao.dataset.acao === "apagar" && confirm("Apagar essa mensagem pra todo mundo?")) {
    if (!enviar({ type: "delete-message", id: m.id }))
      $("#digitando").textContent = "⚠ Sem conexão agora — tenta apagar de novo quando voltar.";
  }
});

// deslizar a bolha pro ladinho = responder (igual WhatsApp)
(function deslizarParaResponder() {
  const caixa = $("#mensagens");
  let bolhaAtual = null, x0 = 0, y0 = 0, dx = 0, arrastando = false;
  caixa.addEventListener("pointerdown", (e) => {
    const el = e.target.closest(".msg:not(.sistema):not(.apagada)");
    if (!el || e.target.closest("button")) return;
    bolhaAtual = el; x0 = e.clientX; y0 = e.clientY; dx = 0; arrastando = false;
  });
  caixa.addEventListener("pointermove", (e) => {
    if (!bolhaAtual) return;
    const ddx = e.clientX - x0, ddy = e.clientY - y0;
    if (!arrastando && Math.abs(ddx) > 12 && Math.abs(ddx) > Math.abs(ddy) * 1.4) {
      arrastando = true;
      bolhaAtual.classList.add("arrastando");
      bolhaAtual.setPointerCapture?.(e.pointerId);
    }
    if (arrastando) {
      dx = Math.max(-90, Math.min(90, ddx));
      bolhaAtual.style.transform = `translateX(${dx}px)`;
    }
  });
  const soltar = () => {
    if (!bolhaAtual) return;
    const el = bolhaAtual, distancia = dx;
    bolhaAtual = null; arrastando = false; dx = 0;
    el.classList.remove("arrastando");
    el.classList.add("voltando");
    el.style.transform = "";
    setTimeout(() => el.classList.remove("voltando"), 200);
    if (Math.abs(distancia) >= 56)
      comecarResponder(mensagensPorId.get(Number(el.dataset.id)));
  };
  caixa.addEventListener("pointerup", soltar);
  caixa.addEventListener("pointercancel", soltar);
})();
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
  $("#email").hidden = modo !== "criar";
  $("#telefone").hidden = modo !== "criar";
  $("#canal-verificacao").hidden = modo !== "criar";
  $("#termos-label").hidden = modo !== "criar";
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
  const payload = editandoId !== null
    ? { type: "edit-message", id: editandoId, text: texto }
    : { type: "message", text: texto, ...(respondendoA ? { replyTo: respondendoA.id } : {}) };
  if (!enviar(payload)) {
    $("#digitando").textContent = "⚠ Sem conexão agora — teu texto ficou aí, manda de novo quando voltar.";
    return;
  }
  $("#texto").value = ""; $("#contador").textContent = "500";
  cancelarContexto();
  rolar(); // mandou, desce junto — a bolha confirma quando o servidor ecoa
});
$("#texto").addEventListener("keydown", (e) => {
  if (e.key === "Escape" && (respondendoA || editandoId !== null))
    $("#barra-contexto-cancelar").click();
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

$("#form-codigo").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#codigo-erro").textContent = "";
  try { await verificarCodigo(); }
  catch (err) { $("#codigo-erro").textContent = err.message; }
});
$("#reenviar-codigo").addEventListener("click", async () => {
  $("#codigo-erro").textContent = "";
  try {
    const r = await fetch("/api/auth/resend-code", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nick: nickPendenteCodigo }),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(dados.erro || "Deu ruim, tenta de novo.");
    if (dados.codigoDev) $("#codigo").value = dados.codigoDev;
    $("#codigo-sub").textContent = dados.codigoEnviado === false && dados.aviso ? dados.aviso
    : dados.canalConfigurado === false
      ? `O envio por ${dados.canal === "telefone" ? "SMS" : "e-mail"} ainda não foi configurado neste servidor — avisa o dono pra configurar e pede pra reenviar.`
      : `Código novo enviado pro teu ${dados.canal === "telefone" ? "telefone por SMS" : "e-mail"}. Vale 15 minutos.`;
  } catch (err) { $("#codigo-erro").textContent = err.message; }
});
$("#voltar-entrada").addEventListener("click", () => mostrarEntrada());
$("#ver-termos").addEventListener("click", () => $("#dialogo-termos").showModal());
$("#fechar-termos").addEventListener("click", () => $("#dialogo-termos").close());
$("#atualizar-voltar").addEventListener("click", () => mostrarEntrada());
$("#form-atualizar").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("#atualizar-erro").textContent = "";
  try {
    const r = await fetch("/api/auth/atualizar-cadastro", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        nick: nickPendenteCodigo, senha: senhaPendenteAtualizar,
        email: $("#atualizar-email").value.trim(),
        telefone: $("#atualizar-telefone").value.trim(),
        canal: document.querySelector('input[name="canal-atualizar"]:checked')?.value ?? "email",
        aceitouTermos: $("#atualizar-aceitou-termos").checked,
      }),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(dados.erro || "Deu ruim, tenta de novo.");
    senhaPendenteAtualizar = "";
    if (dados.pendenteVerificacao) { mostrarCodigo(nickPendenteCodigo, dados); return; }
    token = dados.token;
    localStorage.setItem("chat-token", token);
    entrar();
  } catch (err) { $("#atualizar-erro").textContent = err.message; }
});

// foto de perfil: escolhe, reduz pra 256px no navegador e sobe
$("#minha-foto").addEventListener("click", () => $("#arquivo-foto").click());
$("#arquivo-foto").addEventListener("change", async (e) => {
  const arquivo = e.target.files?.[0];
  e.target.value = "";
  if (!arquivo) return;
  try {
    const bitmap = await createImageBitmap(arquivo);
    const lado = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    canvas.getContext("2d").drawImage(bitmap,
      (bitmap.width - lado) / 2, (bitmap.height - lado) / 2, lado, lado, 0, 0, 256, 256);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.82);
    const r = await fetch("/api/auth/avatar", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ avatar: dataUrl }),
    });
    const dados = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(dados.erro || "Não consegui salvar a foto.");
    meuAvatar = dados.user.avatar ?? null;
    renderMinhaFoto();
  } catch (err) {
    $("#digitando").textContent = "⚠ " + err.message;
  }
});

// clicar na foto/nome de alguém abre o PV; clicar numa conversa também
document.addEventListener("click", (e) => {
  const alvo = e.target.closest("[data-abrir-pv]");
  if (alvo) { abrirPv(alvo.dataset.abrirPv); return; }
  const conversa = e.target.closest("#conversas li[data-pv]");
  if (conversa && conversa.dataset.pv !== salaAtual)
    enviar({ type: "switch-room", room: conversa.dataset.pv });
});

// PWA: service worker + botão instalar
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("/sw.js").catch(() => {});
let promptInstalar = null;
addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  promptInstalar = e;
  $("#instalar").hidden = false;
});
$("#instalar").addEventListener("click", async () => {
  if (!promptInstalar) return;
  promptInstalar.prompt();
  await promptInstalar.userChoice.catch(() => {});
  promptInstalar = null;
  $("#instalar").hidden = true;
});
addEventListener("appinstalled", () => { $("#instalar").hidden = true; });

conectar();
