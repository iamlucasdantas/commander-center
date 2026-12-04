"use client";

import { useMemo, useState } from "react";
import { REQUEST_LABEL, type RequestStatus, type ServiceRequest } from "@/lib/requests";

// PEDIDOS SAAS DA COMUNIDADE (pedido do Lucas, 2026-12-03): bloco da
// página da Comunidade no /v2 com o que os membros pediram pela
// Conversation AI (acesso, pausar, link), o que o painel executou e o
// que ficou pendente ou falhou. O Lucas fecha, cancela ou reexecuta
// pelo PATCH /api/requests; o agente faz o mesmo pelo MCP.

const STATUS_LABEL: Record<RequestStatus, string> = {
  novo: "Novo",
  feito: "Feito",
  falhou: "Falhou",
  pendente: "Pendente",
  cancelado: "Cancelado",
};

function fmtWhen(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "America/Chicago",
  });
}

export default function RequestsSection({ initial }: { initial: ServiceRequest[] }) {
  const [items, setItems] = useState<ServiceRequest[]>(initial);
  const [showClosed, setShowClosed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const sorted = useMemo(() => [...items].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)), [items]);
  const open = sorted.filter((r) => r.status === "novo" || r.status === "pendente" || r.status === "falhou");
  const closed = sorted.filter((r) => r.status === "feito" || r.status === "cancelado");
  const attention = open.filter((r) => r.status !== "novo").length;

  async function setStatus(r: ServiceRequest, status: RequestStatus) {
    if (busyId) return;
    setBusyId(r.id);
    setMsg(null);
    try {
      const res = await fetch("/api/requests", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: r.id, status }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok && data.request) {
        setItems((prev) => prev.map((x) => (x.id === r.id ? (data.request as ServiceRequest) : x)));
      } else {
        setMsg(data.error ?? "The change could not be saved.");
      }
    } catch {
      setMsg("The change could not be saved.");
    }
    setBusyId(null);
  }

  function card(r: ServiceRequest) {
    const detail =
      r.tipo === "acesso" ? `Usuário: ${r.emailUsuario ?? "—"}`
        : r.tipo === "link" ? `${r.linkNome ?? "—"} → ${r.linkUrl ?? "—"}`
          : r.tipo === "stevo" ? `${r.empresa ?? r.solicitanteNome ?? "—"} · ${r.produto ?? "Plano Start"}${r.telefone ? ` · ${r.telefone}` : ""}`
            : "";
    return (
      <div className={`sugg-card st-${r.status === "feito" ? "feita" : r.status === "cancelado" ? "descartada" : "nova"}`} key={r.id}>
        <div className="sugg-head">
          <span className="sugg-agent">{REQUEST_LABEL[r.tipo]}</span>
          <span className={`sugg-status st-${r.status === "feito" ? "feita" : r.status === "cancelado" ? "descartada" : r.status === "novo" ? "nova" : "aprovada"}`}>
            {STATUS_LABEL[r.status]}
          </span>
          <span className="sugg-when">{fmtWhen(r.createdAt)} · Chicago</span>
        </div>
        <div className="sugg-title">
          {r.solicitanteNome || r.solicitanteEmail}
          <small className="note">{r.solicitanteEmail} · subconta: {r.subcontas.length ? r.subcontas.join(", ") : r.subconta || "—"}</small>
        </div>
        {detail && <p className="sugg-why">{detail}</p>}
        {r.resultado && r.status === "feito" && <p className="sugg-why">{r.resultado}</p>}
        {r.motivo && r.status !== "feito" && (
          <p className="sugg-why" style={{ color: "#F7B58F" }}>{r.motivo}{r.hlStatus ? ` (HL ${r.hlStatus})` : ""}</p>
        )}
        <div className="sugg-actions">
          <span className="sugg-spacer" />
          {r.by && <span className="sugg-when">por {r.by} · {r.tentativas} tentativa{r.tentativas === 1 ? "" : "s"}</span>}
          {r.status !== "feito" && r.status !== "cancelado" && (
            <button type="button" className="tagbtn" disabled={busyId === r.id} onClick={() => setStatus(r, "novo")}>Executar de novo</button>
          )}
          {r.status !== "feito" && (
            <button type="button" className="tagbtn" disabled={busyId === r.id} onClick={() => setStatus(r, "feito")}>Marcar feito</button>
          )}
          {r.status !== "cancelado" && r.status !== "feito" && (
            <button type="button" className="tagbtn" disabled={busyId === r.id} onClick={() => setStatus(r, "cancelado")}>Cancelar</button>
          )}
          {(r.status === "feito" || r.status === "cancelado") && (
            <button type="button" className="tagbtn" disabled={busyId === r.id} onClick={() => setStatus(r, "pendente")}>Reabrir</button>
          )}
        </div>
      </div>
    );
  }

  return (
    <section aria-label="SaaS requests">
      <h2>
        Pedidos SaaS
        {attention > 0 && <span className="sugg-newcount">{attention} para olhar</span>}
      </h2>
      {msg && <p className="resultbad" style={{ fontSize: 13.5, margin: "0 0 10px" }}>{msg}</p>}
      {sorted.length === 0 ? (
        <div className="card">
          <p style={{ fontSize: 14, color: "#B7A69B" }}>
            Nenhum pedido ainda. Quando um membro pedir acesso, pausa ou link personalizado pela
            Conversation AI da Comunidade, o pedido aparece aqui com o que o painel executou.
          </p>
        </div>
      ) : (
        <>
          {open.length === 0 && (
            <p style={{ fontSize: 13.5, color: "#B7A69B", margin: "0 0 10px" }}>Nenhum pedido aberto.</p>
          )}
          <div className="sugg-list">{open.map(card)}</div>
          {closed.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <button type="button" className="tagbtn" onClick={() => setShowClosed((v) => !v)}>
                {showClosed ? "Esconder" : "Mostrar"} {closed.length} feito{closed.length === 1 ? "" : "s"}/cancelado{closed.length === 1 ? "" : "s"}
              </button>
              {showClosed && <div className="sugg-list" style={{ marginTop: 10 }}>{closed.map(card)}</div>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
