import { createHmac, randomUUID } from "crypto";

// WEBHOOK DO OPENBOT (pedido do Lucas, 2026-12-02): o botão "Start" de
// uma tarefa acorda a rotina de webhook do Chief of Staff (Mourinho) no
// OpenBot. Formato exigido pelo OpenBot:
//   POST <url>  body { type, occurredAt, data }
//   x-openbot-timestamp:   segundos Unix (até 300 s de diferença)
//   x-openbot-delivery-id: ID único (repetição = duplicata, 200)
//   x-openbot-signature:   sha256=<hex HMAC-SHA256 de
//                          "<timestamp>.<delivery id>.<corpo exato>">
// Respostas: 202 aceito, 200 duplicata, 401 assinatura, 503 OpenBot
// desligado ou ocupado. URL e segredo vivem só nas envs do Vercel
// OPENBOT_START_WEBHOOK_URL e OPENBOT_START_WEBHOOK_SECRET; sem as duas,
// o envio responde "not configured" e nada sai.

export interface WebhookResult {
  ok: boolean;
  httpStatus: number;
  deliveryId: string;
  error?: string;
}

export function startWebhookConfigured(): boolean {
  return Boolean(process.env.OPENBOT_START_WEBHOOK_URL && process.env.OPENBOT_START_WEBHOOK_SECRET);
}

/** Assinatura no formato do OpenBot. Exportada para o teste local. */
export function signOpenBot(secret: string, timestamp: string, deliveryId: string, body: string): string {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${deliveryId}.${body}`).digest("hex");
}

export async function sendStartWebhook(data: Record<string, unknown>): Promise<WebhookResult> {
  const url = process.env.OPENBOT_START_WEBHOOK_URL;
  const secret = process.env.OPENBOT_START_WEBHOOK_SECRET;
  const deliveryId = `cc-start-${randomUUID()}`;
  if (!url || !secret) {
    return { ok: false, httpStatus: 0, deliveryId, error: "not configured" };
  }
  const body = JSON.stringify({ type: "task.start", occurredAt: new Date().toISOString(), data });
  const timestamp = String(Math.floor(Date.now() / 1000));
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-openbot-timestamp": timestamp,
        "x-openbot-delivery-id": deliveryId,
        "x-openbot-signature": signOpenBot(secret, timestamp, deliveryId, body),
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    const ok = res.status === 202 || res.status === 200;
    const reason: Record<number, string> = {
      401: "OpenBot refused the signature",
      404: "the OpenBot routine is gone",
      413: "task too large to send",
      503: "OpenBot is offline or busy, try again in a minute",
    };
    return { ok, httpStatus: res.status, deliveryId, error: ok ? undefined : reason[res.status] ?? `OpenBot answered ${res.status}` };
  } catch {
    return { ok: false, httpStatus: 0, deliveryId, error: "OpenBot did not answer" };
  }
}
