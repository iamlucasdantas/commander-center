// TAREFAS no Commander Center 2.0 (pedido do Lucas, 2026-12-02): a
// mesma lista P1/P2/P3 de /priorities, dentro do chrome v2, com o botão
// "Start" em cada tarefa aberta (manda ao Mourinho, que monta o time e
// começa; se faltar algo do Lucas, entrevista no OpenBot). Filtro por
// conta pelos chips (?project=<slug>), para abrir só as de um cliente.
import Link from "next/link";
import { ACCOUNTS } from "@/lib/accounts";
import { effectivePriority, getState, stateConfigured } from "@/lib/state";
import { startWebhookConfigured } from "@/lib/openbot-webhook";
import TasksPanel from "@/components/TasksPanel";

export const dynamic = "force-dynamic";

export default async function V2TasksPage({
  searchParams,
}: {
  searchParams: Promise<{ project?: string }>;
}) {
  const sp = await searchParams;
  const configured = stateConfigured();
  const state = configured ? await getState(0).catch(() => null) : null;
  const all = state?.tasks ?? [];
  const project = typeof sp.project === "string" && sp.project ? sp.project : "";
  const tasks = project ? all.filter((t) => t.project === project) : all;
  const open = tasks.filter((t) => t.status === "open");
  const counts = ([1, 2, 3] as const).map((p) => open.filter((t) => effectivePriority(t) === p).length);

  // Chips: contas com tarefa aberta, as de mais tarefas primeiro.
  const perProject = new Map<string, number>();
  for (const t of all) if (t.status === "open" && t.project) perProject.set(t.project, (perProject.get(t.project) ?? 0) + 1);
  const chips = [...perProject.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([slug, n]) => ({ slug, n, name: ACCOUNTS.find((a) => a.slug === slug)?.name ?? slug }));
  const current = project ? ACCOUNTS.find((a) => a.slug === project)?.name ?? project : "";

  return (
    <div>
      <h1 style={{ margin: "0 0 4px", fontSize: 26 }}>Tasks{current ? ` · ${current}` : ""}</h1>
      <p className="sub" style={{ marginBottom: 14 }}>
        {open.length} open · {counts[0]} P1 · {counts[1]} P2 · {counts[2]} P3 · press <b>Start</b> and Mourinho picks the agents and begins.
        If he needs something from you (a link, an image, a decision), he interviews you in OpenBot.
      </p>

      {!startWebhookConfigured() && (
        <div className="unvsummary" style={{ marginBottom: 14 }}>
          <b>Start is not connected yet.</b> The button needs the OpenBot webhook in the panel settings; until then it answers
          &quot;not connected&quot; and nothing is sent.
        </div>
      )}

      <div className="v2-chips">
        <Link href="/v2/tasks" className={`v2-chip${project ? "" : " on"}`}>All</Link>
        {chips.map((c) => (
          <Link key={c.slug} href={`/v2/tasks?project=${encodeURIComponent(c.slug)}`} className={`v2-chip${project === c.slug ? " on" : ""}`}>
            {c.name} · {c.n}
          </Link>
        ))}
      </div>

      {!configured ? (
        <div className="card statuscard">
          <div className="statusbig">Internal storage is not configured yet</div>
        </div>
      ) : (
        <TasksPanel key={project || "all"} initialTasks={tasks} />
      )}
    </div>
  );
}
