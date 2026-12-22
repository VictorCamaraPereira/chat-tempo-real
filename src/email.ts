/**
 * Envio do código de verificação por e-mail via Resend (API HTTP, sem SDK).
 * Precisa de RESEND_API_KEY + EMAIL_FROM nas variáveis do projeto.
 * Sem isso, retorna "nao-configurado" — o servidor avisa na tela em vez
 * de fingir que enviou. Conta antiga (sem e-mail) não é afetada.
 */

export type ResultadoEnvio = "enviado" | "nao-configurado" | "falhou";

export function emailConfigurado(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

/** Só pra teste local: CHAT_EMAIL_DEV=1 fora da Vercel devolve o código na resposta. */
export function emailDevLocal(): boolean {
  return process.env.CHAT_EMAIL_DEV === "1" && !process.env.VERCEL;
}

export async function enviarCodigoEmail(
  email: string, nick: string, codigo: string,
): Promise<ResultadoEnvio> {
  if (!emailConfigurado()) return "nao-configurado";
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
      return "falhou";
    }
    return "enviado";
  } catch (e) {
    console.error("Falha ao enviar e-mail de verificação:", e);
    return "falhou";
  }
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
