"use client";

import { useState } from "react";
import Link from "next/link";
import type { PanelTask } from "@/lib/state";
import { StartButton } from "@/components/TasksPanel";

// Tarefas abertas DESTE cliente no topo da página da conta (pedido do
// Lucas, 2026-12-02), cada uma com "Start": manda ao Mourinho, que monta
// o time e começa. Ordem: P1, P2, P3; dentro da faixa, a mais antiga.
export default function ClientTasks({ slug, initial }: { slug: string; initial: PanelTask[] }) {
  const [tasks, setTasks] = useState(initial);
  if (!tasks.length) return null;
  const effP = (t: PanelTask) => (t.supportTicket && !t.definitiveSolution ? 3 : t.priority);
  const sorted = [...tasks].sort((a, b) => effP(a) - effP(b) || (a.createdAt < b.createdAt ? -1 : 1));
  const shown = sorted.slice(0, 6);
  return (
    <div className="card v2-ctasks">
      <div className="v2-ctasks-head">
        <span className="label">Open tasks · {tasks.length}</span>
        <Link href={`/v2/tasks?project=${encodeURIComponent(slug)}`} className="v2-more">All tasks →</Link>
      </div>
      {shown.map((t) => (
        <div className="v2-ctask" key={t.id}>
          <span className={`v2-pill p${effP(t)}`}>P{effP(t)}</span>
          <div className="v2-ctask-main">
            <div className="tasktitle">{t.title}</div>
            {t.note && <small className="v2-ctask-note">{t.note}</small>}
          </div>
          <StartButton task={t} onDone={(u) => setTasks((prev) => prev.map((x) => (x.id === u.id ? u : x)))} />
        </div>
      ))}
    </div>
  );
}
