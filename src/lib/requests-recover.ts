// PEDIDO INCOMPLETO VIRA PENDENTE (C-01, 2026-12-09): no pedido do Fábio
// (Grupo Silva) a Conversation AI acionou "Pedido de servico SaaS" 4 s ANTES
// de gravar nome e subconta, e nunca gravou pedido_tipo. O webhook chegou
// sem tipo, o painel devolveu 400 e não guardou nada, mas a IA já tinha dito
// "Registrei". Agora, quando chega contact_id + e-mail sem tipo, o painel
// relê os campos pedido_* do contato e GUARDA o pedido como "pendente"
// (nunca executa: pedido_tipo do contato pode ser de um pedido antigo).
// Quem trata pendentes (fila do De Bruyne, update_request novo) confere na
// conversa e executa. O cliente recebe o texto de pendente pelo workflow
// "Pedido respondido" (WhatsApp da Comunidade, regra 27).
//
// Módulo puro (sem import de runtime) para os testes rodarem com node --test.
import type { RequestType } from "./requests-types";

/** IDs dos campos de contato da Comunidade (Settings › Custom Fields). */
export const PEDIDO_FIELD_IDS: Record<string, string> = {
  YzwoeJvWONAKd005vaFt: "pedido_tipo",
  uMqtDXBQOmBrqbSdheIr: "pedido_subconta",
  ceVEOFA76StTCsPtpe5g: "pedido_link_nome",
  O1aAp6YNN5kzaJnSkrEh: "pedido_link_url",
  BRS6ewS3Lumg15fsJ50y: "pedido_email_usuario",
};

const INPUT_KEYS = ["pedido_subconta", "pedido_link_nome", "pedido_link_url", "pedido_email_usuario"] as const;

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** Corpo do webhook achatado (plano ou customData), como parseIncoming lê. */
export function flatBody(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const flat = (o.customData && typeof o.customData === "object" ? { ...o, ...(o.customData as object) } : { ...o }) as Record<string, unknown>;
  delete flat.customData; // senão parseIncoming junta o customData de novo por cima do que foi relido
  return flat;
}

/** Erro de parseIncoming que vale tentar recuperar: só falta de tipo. */
export function isMissingTipo(error: string): boolean {
  return error.startsWith("tipo ");
}

/** Lê os pedido_* de um contato da HighLevel (GET /contacts/{id}). */
export function contactPedidoFields(contact: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const c = (contact && typeof contact === "object" ? (contact as Record<string, unknown>).contact ?? contact : null) as Record<string, unknown> | null;
  const list = Array.isArray(c?.customFields) ? (c!.customFields as unknown[]) : [];
  for (const f of list) {
    if (!f || typeof f !== "object") continue;
    const id = str((f as Record<string, unknown>).id);
    const key = PEDIDO_FIELD_IDS[id];
    const value = str((f as Record<string, unknown>).value ?? (f as Record<string, unknown>).field_value);
    if (key && value) out[key] = value;
  }
  return out;
}

/**
 * Junta o corpo com os campos relidos do contato. O corpo manda; o contato
 * só preenche o que veio vazio. pedido_tipo do contato NÃO entra: é escrito
 * pelo próprio painel a cada resposta e quase sempre é de um pedido antigo.
 */
export function mergeFromContact(body: Record<string, unknown>, fields: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...body };
  for (const k of INPUT_KEYS) {
    const short = k.replace(/^pedido_/, "");
    if (!str(out[k]) && !str(out[short]) && fields[k]) out[k] = fields[k];
  }
  return out;
}

/**
 * Tipo provável pelos campos, só quando não há dúvida. Nunca "pausar"
 * (pausar não deixa campo próprio) e nunca quando link e e-mail vêm juntos.
 */
export function inferTipo(src: Record<string, unknown>): RequestType | null {
  const url = str(src.link_url ?? src.pedido_link_url);
  const email = str(src.email_usuario ?? src.pedido_email_usuario);
  if (url && !email) return "link";
  if (email && !url) return "acesso";
  return null;
}

export function incompleteMotivo(tipo: RequestType, missing: string[]): string {
  const falta = missing.length ? ` Ainda falta: ${missing.join(", ")}.` : "";
  return (
    `Chegou sem tipo (a IA acionou o pedido antes de gravar os campos). Tipo deduzido pelos campos: ${tipo}.${falta} ` +
    "Não foi executado: confira na conversa e, se estiver certo, use update_request status novo (com os campos corrigidos)."
  );
}

/** Campos obrigatórios que ainda faltam para o tipo. */
export function missingFor(tipo: RequestType, src: Record<string, unknown>): string[] {
  const has = (a: string) => Boolean(str(src[a] ?? src[`pedido_${a}`]));
  const need: string[] = ["subconta"];
  if (tipo === "link") need.push("link_nome", "link_url");
  if (tipo === "acesso") need.push("email_usuario");
  return need.filter((k) => !has(k));
}
