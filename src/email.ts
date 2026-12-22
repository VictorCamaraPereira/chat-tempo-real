/**
 * Envio do código de verificação por e-mail via Resend (API HTTP, sem SDK).
 * Precisa de RESEND_API_KEY + EMAIL_FROM nas variáveis do projeto.
 * Sem isso, retorna "nao-configurado" — o servidor avisa na tela em vez
 * de fingir que enviou. Conta antiga (sem e-mail) não é afetada.
 */

export type ResultadoEnvio = "enviado" | "nao-configurado" | "falhou";

export function emailConfigurado(): boolean {
  return Boolean((process.env.RESEND_API_KEY && process.env.EMAIL_FROM)
    || ((process.env.SMTP_USER || process.env.GMAIL_USER) && (process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD)));
}

/** Só pra teste local: CHAT_EMAIL_DEV=1 fora da Vercel devolve o código na resposta. */
export function emailDevLocal(): boolean {
  return process.env.CHAT_EMAIL_DEV === "1" && !process.env.VERCEL;
}

export async function enviarCodigoEmail(
  email: string, nick: string, codigo: string,
): Promise<ResultadoEnvio> {
  if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM) return enviarCodigoSmtp(email, nick, codigo);
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: process.env.EMAIL_FROM,
        to: [email],
        subject: `${codigo} é teu código do Recado da Lanchonete`,
        text: `Salve, ${nick}!\n\nTeu código de verificação é: ${codigo}\n\nVale por 15 minutos. Se não foi tu que criou a conta, ignora esse e-mail.`,
        html: `<p>Salve, <b>${nick}</b>!</p><p>Teu código de verificação é:</p>`
          + `<p style="font-size:32px;font-weight:bold;letter-spacing:6px">${codigo}</p>`
          + `<p>Vale por 15 minutos. Se não foi tu que criou a conta, ignora esse e-mail.</p>`,
      }),
    });
    if (!r.ok) {
      console.error("Resend recusou o envio:", r.status);
      const smtp = await enviarCodigoSmtp(email, nick, codigo);
      return smtp === "enviado" ? "enviado" : "falhou";
    }
    return "enviado";
  } catch (e) {
    console.error("Falha ao enviar e-mail de verificação:", e);
    return "falhou";
  }
}


/** SMTP direto (Gmail: GMAIL_USER + GMAIL_APP_PASSWORD; ou SMTP_HOST/PORT/USER/PASS). */
async function enviarCodigoSmtp(email: string, nick: string, codigo: string): Promise<ResultadoEnvio> {
  const user = process.env.SMTP_USER || process.env.GMAIL_USER;
  const pass = process.env.SMTP_PASS || process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return "nao-configurado";
  const host = process.env.SMTP_HOST || "smtp.gmail.com";
  const port = Number(process.env.SMTP_PORT || 465);
  const from = process.env.EMAIL_FROM || user;
  const tls = await import("tls");
  return await new Promise<ResultadoEnvio>((resolve) => {
    const sock = tls.connect(port, host, { servername: host });
    let buf = ""; let etapa = 0; let feito = false;
    const fim = (r: ResultadoEnvio) => { if (!feito) { feito = true; try { sock.end(); } catch {} resolve(r); } };
    sock.setTimeout(15000, () => fim("falhou"));
    sock.on("error", (e) => { console.error("SMTP falhou:", e.message); fim("falhou"); });
    const send = (linha: string) => sock.write(linha + "\r\n");
    const msg = [
      `From: Recado da Lanchonete <${from}>`, `To: ${email}`,
      `Subject: =?UTF-8?B?${Buffer.from(`${codigo} é teu código do Recado da Lanchonete`).toString("base64")}?=`,
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "",
      `Salve, ${nick}!`, "", `Teu código de verificação é: ${codigo}`, "",
      "Vale por 15 minutos. Se não foi tu que criou a conta, ignora esse e-mail.", ".",
    ].join("\r\n");
    sock.on("data", (d) => {
      buf += d.toString();
      if (!/\r\n$/.test(buf) || /^\d{3}-/m.test(buf.split("\r\n").slice(-2)[0] ?? "")) {
        // espera resposta completa (linha final "NNN ")
        if (!/\n\d{3} /.test("\n" + buf)) return;
      }
      const code = Number(buf.slice(0, 3)); buf = "";
      if (etapa === 0 && code === 220) { etapa++; send(`EHLO ${host}`); }
      else if (etapa === 1 && code === 250) { etapa++; send("AUTH LOGIN"); }
      else if (etapa === 2 && code === 334) { etapa++; send(Buffer.from(user).toString("base64")); }
      else if (etapa === 3 && code === 334) { etapa++; send(Buffer.from(pass).toString("base64")); }
      else if (etapa === 4 && code === 235) { etapa++; send(`MAIL FROM:<${from}>`); }
      else if (etapa === 5 && code === 250) { etapa++; send(`RCPT TO:<${email}>`); }
      else if (etapa === 6 && code === 250) { etapa++; send("DATA"); }
      else if (etapa === 7 && code === 354) { etapa++; sock.write(msg + "\r\n"); }
      else if (etapa === 8 && code === 250) { send("QUIT"); fim("enviado"); }
      else { console.error("SMTP recusou na etapa", etapa, code); fim("falhou"); }
    });
  });
}

/** SMS via Twilio (TWILIO_ACCOUNT_SID + TWILIO_AUTH_TOKEN + TWILIO_FROM). */
export function smsConfigurado(): boolean {
  return Boolean(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN && process.env.TWILIO_FROM);
}

export async function enviarCodigoSms(
  telefone: string, nick: string, codigo: string,
): Promise<ResultadoEnvio> {
  if (!smsConfigurado()) return "nao-configurado";
  try {
    const sid = process.env.TWILIO_ACCOUNT_SID!;
    const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
      method: "POST",
      headers: {
        Authorization: "Basic " + Buffer.from(`${sid}:${process.env.TWILIO_AUTH_TOKEN}`).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        From: process.env.TWILIO_FROM!,
        To: `+55${telefone}`,
        Body: `Recado da Lanchonete: teu código de verificação é ${codigo}. Vale 15 minutos.`,
      }),
    });
    if (!r.ok) {
      console.error("Twilio recusou o SMS:", r.status);
      return "falhou";
    }
    return "enviado";
  } catch (e) {
    console.error("Falha ao enviar SMS de verificação:", e);
    return "falhou";
  }
}

/** Envia pelo canal que a pessoa escolheu: e-mail ou telefone (SMS). */
export async function enviarCodigo(
  canal: "email" | "telefone",
  destino: { email: string; telefone?: string },
  nick: string, codigo: string,
): Promise<ResultadoEnvio> {
  return canal === "telefone" && destino.telefone
    ? enviarCodigoSms(destino.telefone, nick, codigo)
    : enviarCodigoEmail(destino.email, nick, codigo);
}

export function canalConfigurado(canal: "email" | "telefone"): boolean {
  return canal === "telefone" ? smsConfigurado() : emailConfigurado();
}
