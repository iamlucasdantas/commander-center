import { NextResponse } from "next/server";
import { ACCOUNTS } from "@/lib/accounts";
import { appendLog, getState, makeLogEntry, mutateState, stateConfigured, type PanelTask, type TaskStart } from "@/lib/state";
import { sendStartWebhook, startWebhookConfigured } from "@/lib/openbot-webhook";

// "START" DE UMA TAREFA (pedido do Lucas, 2026-12-02): "clicar em
// iniciar e já mandar para o Mourinho; ele identifica as pessoas que
// precisam estar na operação e só começa a fazer; se precisar de
// informação minha, faz o processo de entrevista comigo".
//   POST /api/tasks/start  { id, force? }
// Lê a tarefa, manda ao Chief of Staff pelo webhook assinado do OpenBot
// (lib/openbot-webhook.ts) e grava o recibo em task.start. Clique
// repetido em menos de 2 minutos responde 409, a não ser com force.
// Cada envio deixa uma linha no log do painel, sem segredo.
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const REPEAT_GUARD_MS = 2 * 60_000;

export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { id?: unknown; force?: unknown } | null;
  const id = typeof body?.id === "string" ? body.id : "";
  if (!id) return NextResponse.json({ ok: false, error: "id is required" }, { status: 400 });
  if (!stateConfigured()) {
    return NextResponse.json({ ok: false, error: "Internal storage is not configured yet" }, { status: 503 });
  }
  if (!startWebhookConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Start is not connected yet: the OpenBot webhook is missing in the panel settings." },
      { status: 503 },
    );
  }

  const task = (await getState(0)).tasks.find((t) => t.id === id);
  if (!task) return NextResponse.json({ ok: false, error: "Task not found" }, { status: 404 });
  if (task.status !== "open") {
    return NextResponse.json({ ok: false, error: "This task is already done" }, { status: 409 });
  }
  const last = task.start;
  if (
    body?.force !== true &&
    last?.status === "sent" &&
    Date.now() - new Date(last.requestedAt).getTime() < REPEAT_GUARD_MS
  ) {
    return NextResponse.json({ ok: false, error: "Already sent to Mourinho a moment ago", task }, { status: 409 });
  }

  const account = task.project ? ACCOUNTS.find((a) => a.slug === task.project) : undefined;
  const origin = new URL(req.url).origin;
  const result = await sendStartWebhook({
    taskId: task.id,
    title: task.title,
    priority: task.priority,
    project: task.project ?? null,
    account: account?.name ?? null,
    note: task.note ? task.note.slice(0, 4000) : null,
    createdBy: task.by ?? task.origin,
    requestedBy: "Lucas (Start button)",
    panelUrl: account ? `${origin}/v2/account/${account.slug}` : `${origin}/v2/tasks`,
  });

  const receipt: TaskStart = {
    requestedAt: new Date().toISOString(),
    status: result.ok ? "sent" : "failed",
    httpStatus: result.httpStatus,
    deliveryId: result.deliveryId,
    error: result.error,
  };

  let updated: PanelTask | null = null;
  try {
    await mutateState((s) => {
      const t = s.tasks.find((x) => x.id === id);
      if (!t) return;
      t.start = receipt;
      updated = { ...t };
    });
    await appendLog(
      makeLogEntry({
        slug: account?.slug ?? "agency",
        account: account?.name ?? "Agency",
        action: "manual",
        by: "Lucas",
        kind: "task",
        status: result.ok ? "pending" : "completed",
        title: result.ok
          ? `Start: "${task.title}" sent to Mourinho`.slice(0, 300)
          : `Start failed for "${task.title}": ${result.error}`.slice(0, 300),
      }),
    );
  } catch {
    // O envio já aconteceu; só o recibo não foi gravado.
    return NextResponse.json(
      { ok: result.ok, error: result.ok ? undefined : result.error, warning: "Sent, but the receipt was not saved", task: { ...task, start: receipt } },
      { status: result.ok ? 200 : 502 },
    );
  }

  return NextResponse.json(
    { ok: result.ok, error: result.ok ? undefined : result.error, task: updated ?? { ...task, start: receipt } },
    { status: result.ok ? 200 : 502 },
  );
}
