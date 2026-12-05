import { NextResponse } from "next/server";
import { timingSafeEqual } from "crypto";
import { getState, makeTask, mutateState, stateConfigured } from "@/lib/state";
import {
  applyOutcome, doneReply, executeRequest, makeRequest, notifyHighLevel, parseIncoming,
  REQUEST_STATUSES, requestsConfigured, requestsSlug, shouldNotify, stevoTaskDraft,
  type RequestStatus, type ServiceRequest,
} from "@/lib/requests";

// PEDIDOS SAAS DA COMUNIDADE (pedido do Lucas, 2026-12-03): porta de
// entrada do workflow "Pedido de serviço" da HighLevel. Desenho em
// Shared/Central/PEDIDOS-SAAS.md.
//
//   POST /api/requests
//   Header: x-request-key = env REQUEST_KEY (sem a env, 503: a porta
//   nunca fica aberta por engano).
//   Body (JSON, plano ou dentro de customData):
//     { "tipo": "acesso" | "pausar" | "link" | "stevo",
//       "contact_id": "...", "solicitante_email": "...",
//       "solicitante_nome": "...", "subconta": "<id ou nome>",
//       "email_usuario": "...", "link_nome": "...", "link_url": "..." }
//   O pedido é gravado como "novo", executado NA HORA pela API de
//   agência (verificação de dono antes), gravado com o resultado e
//   devolvido à HighLevel pelo Inbound Webhook (REQUESTS_CALLBACK_URL).
//   A resposta HTTP traz o status final e a mensagem para o cliente,
//   então o workflow também pode usar a própria resposta do webhook.
//   tipo "stevo" (Plano Start, 2026-12-04, ROTINA-PLANO-START.md): vem
//   do workflow 03B com telefone/empresa/produto; o painel só acha a
//   subconta pelo e-mail, abre a tarefa P1 "Stevo: <empresa>" e NÃO
//   manda mensagem ao cliente (só quando o pedido fica "feito"). Compra
//   repetida do mesmo e-mail em 24 h com pedido stevo aberto não cria
//   outro pedido (o 03B tem dois gatilhos).
//
//   GET /api/requests?status=novo|feito|falhou|pendente|cancelado|all
//   Leitura pelo painel (atrás do SSO do Vercel), do mais novo ao mais
//   antigo.
//   PATCH /api/requests { id, status, motivo? } -> controle manual do
//   Lucas no painel (fechar, cancelar, reabrir). Reabrir ("novo")
//   executa de novo e manda mensagem ao contato, então o PATCH exige
//   (desde 2026-12-03, OK do Lucas) uma de duas coisas:
//     - header x-request-key = env REQUEST_KEY (agentes e scripts); ou
//     - ter chegado por um endereço protegido pelo SSO do Vercel
//       (*-lucasdantasprojects.vercel.app, ou a lista da env
//       PANEL_SSO_HOSTS). O Vercel só deixa a chamada chegar aqui
//       depois do login, e roteia pelo Host, então o Host não dá
//       para forjar. O domínio público commander-center-seven não
//       tem SSO: por ele, sem chave, o PATCH devolve 401.
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function err(status: number, error: string) {
  return NextResponse.json({ ok: false, error }, { status });
}

function keyOk(provided: string | null): boolean {
  const expected = process.env.REQUEST_KEY;
  if (!expected || !provided) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  if (!requestsConfigured()) return err(503, "Requests endpoint is not configured");
  if (!keyOk(req.headers.get("x-request-key"))) return err(401, "Invalid request key");
  if (!stateConfigured()) return err(503, "Internal storage is not configured yet");

  const body = await req.json().catch(() => null);
  const parsed = parseIncoming(body);
  if (!parsed.ok) return err(400, parsed.error);

  if (parsed.req.tipo === "stevo") {
    const cutoff = Date.now() - 24 * 3600 * 1000;
    const dup = (await getState(0)).requests.find(
      (x) =>
        x.tipo === "stevo" &&
        x.solicitanteEmail === parsed.req.solicitante_email &&
        (x.status === "novo" || x.status === "pendente" || x.status === "falhou") &&
        Date.parse(x.createdAt) >= cutoff,
    );
    if (dup) {
      return NextResponse.json({ ok: true, id: dup.id, tipo: dup.tipo, status: dup.status, duplicate: true, motivo: dup.motivo ?? null, notified: false });
    }
  }

  const r = makeRequest(parsed.req);
  try {
    await mutateState((s) => {
      if (!s.requests.some((x) => x.id === r.id)) s.requests.push(r);
    });
  } catch {
    return err(502, "The internal storage did not answer");
  }

  const out = await executeRequest(r);
  const updated = (await applyOutcome(r.id, out, "painel")) ?? { ...r, ...out };
  const notified = await notifyHighLevel(updated);
  let taskId: string | null = null;
  if (updated.tipo === "stevo") {
    const task = makeTask(stevoTaskDraft(updated));
    try {
      await mutateState((s) => {
        if (!s.tasks.some((t) => t.id === task.id)) s.tasks.push(task);
      });
      taskId = task.id;
    } catch {
      taskId = null;
    }
  }
  return NextResponse.json({
    ok: true,
    id: updated.id,
    tipo: updated.tipo,
    status: updated.status,
    mensagem: replyText(updated),
    motivo: updated.motivo ?? null,
    notified,
    ...(updated.tipo === "stevo" ? { taskId } : {}),
  });
}

function replyText(r: ServiceRequest): string {
  if (!shouldNotify(r)) return "";
  // mesma mensagem que vai pelo callback (replyFor), exposta na resposta
  // para o workflow poder usar {{webhook.mensagem}} se preferir
  return r.status === "feito" && r.resultado
    ? doneReply(r.resultado, r.tipo)
    : r.status === "pendente"
      ? "Recebi seu pedido, mas preciso confirmar um detalhe com a equipe. Te respondo aqui em breve."
      : r.status === "falhou"
        ? "Recebi seu pedido, mas deu um erro ao executar. A equipe já foi avisada e te responde aqui."
        : "Recebi seu pedido e já estou executando.";
}

export async function GET(req: Request) {
  if (!stateConfigured()) return NextResponse.json({ ok: true, requests: [], configured: false });
  const url = new URL(req.url);
  const status = (url.searchParams.get("status") ?? "all").trim();
  const s = await getState(0);
  const list = s.requests
    .filter((x) => x.slug === requestsSlug())
    .filter((x) => (status === "all" ? true : x.status === status))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return NextResponse.json({ ok: true, requests: list, configured: true });
}

const SSO_HOST_SUFFIX = "-lucasdantasprojects.vercel.app";

function ssoHost(req: Request): boolean {
  let host = "";
  try {
    host = new URL(req.url).host.toLowerCase();
  } catch {
    return false;
  }
  const extra = (process.env.PANEL_SSO_HOSTS ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return host.endsWith(SSO_HOST_SUFFIX) || extra.includes(host);
}

export async function PATCH(req: Request) {
  if (!keyOk(req.headers.get("x-request-key")) && !ssoHost(req)) {
    return err(
      401,
      "Changing a request needs the panel login: open the panel at https://commander-center-lucasdantasprojects.vercel.app, or ask an agent (update_request).",
    );
  }
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const id = typeof body?.id === "string" ? body.id : "";
  const status = body?.status as RequestStatus;
  const motivo = typeof body?.motivo === "string" ? body.motivo.trim().slice(0, 1000) : undefined;
  if (!id || !REQUEST_STATUSES.includes(status)) {
    return err(400, "id and a valid status (novo, feito, falhou, pendente, cancelado) are required");
  }
  if (!stateConfigured()) return err(503, "Internal storage is not configured yet");

  if (status === "novo") {
    // reexecutar
    const s = await getState(0);
    const r = s.requests.find((x) => x.id === id);
    if (!r) return err(404, "Request not found");
    const out = await executeRequest({ ...r, subcontas: [] });
    const updated = await applyOutcome(id, out, "painel");
    if (!updated) return err(404, "Request not found");
    const notified = await notifyHighLevel(updated);
    return NextResponse.json({ ok: true, request: updated, notified });
  }

  let updated: ServiceRequest | null = null;
  try {
    await mutateState((s) => {
      const x = s.requests.find((v) => v.id === id);
      if (!x) return;
      x.status = status;
      if (motivo !== undefined) x.motivo = motivo || undefined;
      x.by = "painel";
      x.updatedAt = new Date().toISOString();
      updated = { ...x };
    });
  } catch {
    return err(502, "The internal storage did not answer");
  }
  if (!updated) return err(404, "Request not found");
  return NextResponse.json({ ok: true, request: updated });
}
