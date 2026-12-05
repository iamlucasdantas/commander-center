// Tipos e normalização dos Pedidos SaaS, separados de requests.ts para
// state.ts poder importá-los sem ciclo (requests.ts importa state.ts).

export type RequestType = "acesso" | "pausar" | "link" | "stevo";
export type RequestStatus = "novo" | "feito" | "falhou" | "pendente" | "cancelado";

export const REQUEST_TYPES: RequestType[] = ["acesso", "pausar", "link", "stevo"];
export const REQUEST_STATUSES: RequestStatus[] = ["novo", "feito", "falhou", "pendente", "cancelado"];

// Pergunta no fim da resposta de pedido "feito" (ordem do Lucas, 2026-12-04):
// a rotina de retornos do Tite saiu; quem trata a resposta do cliente é a
// Conversation AI na conversa, então a pergunta vai junto da mensagem.
export const DONE_FOLLOW_UP = "Pode testar e me dizer se ficou certo?";

/**
 * Texto ao cliente de um pedido "feito": o resultado + a pergunta, uma vez só.
 * O stevo (Plano Start) fica de fora (Lucas, 2026-12-04, "Aprovar, sem o
 * Plano Start"): o texto dele foi aprovado palavra por palavra e vai como
 * template da Meta, então sai exatamente como está.
 */
export function doneReply(resultado: string, tipo?: RequestType): string {
  if (tipo === "stevo") return resultado;
  const base = resultado.trimEnd();
  return base.endsWith(DONE_FOLLOW_UP) ? base : `${base} ${DONE_FOLLOW_UP}`;
}

export interface ServiceRequest {
  id: string;
  tipo: RequestType;
  status: RequestStatus;
  /** Slug do painel da conta de onde veio o pedido (a Comunidade). */
  slug: string;
  /** Contato da HighLevel que pediu (para a resposta voltar na mesma conversa). */
  contactId: string;
  solicitanteEmail: string;
  solicitanteNome: string;
  /** O que o cliente escreveu como subconta (ID ou nome), como chegou. */
  subconta: string;
  /** IDs resolvidos e conferidos como do solicitante. */
  subcontas: string[];
  emailUsuario?: string;
  linkNome?: string;
  linkUrl?: string;
  /** Pedido stevo (Plano Start): dados do comprador vindos do workflow 03B. */
  telefone?: string;
  empresa?: string;
  produto?: string;
  /** Texto humano do resultado (vai na resposta ao cliente). */
  resultado?: string;
  /** Motivo técnico do falhou/pendente, sem segredo. */
  motivo?: string;
  hlStatus?: number;
  /** Quem fechou (agente ou "painel"). */
  by?: string;
  tentativas: number;
  /** Último aviso enviado ao cliente: chave status + texto (ver notifyHighLevel). */
  avisado?: string;
  avisadoEm?: string;
  createdAt: string;
  updatedAt: string;
}

export const REQUEST_LABEL: Record<RequestType, string> = {
  acesso: "Acesso a usuário",
  pausar: "Pausar conta",
  link: "Link personalizado",
  stevo: "WhatsApp (Stevo)",
};

export const LOCATION_ID_RE = /^[A-Za-z0-9]{12,40}$/;

export function requestsConfigured(): boolean {
  return Boolean(process.env.REQUEST_KEY);
}

/** Slug da conta de onde os pedidos chegam (a Comunidade, por padrão). */
export function requestsSlug(): string {
  return process.env.REQUESTS_SLUG || "comunidade-magnetic-flows";
}

export function normalizeRequest(raw: unknown): ServiceRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<ServiceRequest>;
  if (typeof r.id !== "string" || !REQUEST_TYPES.includes(r.tipo as RequestType)) return null;
  const createdAt = typeof r.createdAt === "string" ? r.createdAt : new Date(0).toISOString();
  const s = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  const opt = (v: unknown, max: number) => (typeof v === "string" && v ? v.slice(0, max) : undefined);
  return {
    id: r.id,
    tipo: r.tipo as RequestType,
    status: REQUEST_STATUSES.includes(r.status as RequestStatus) ? (r.status as RequestStatus) : "novo",
    slug: s(r.slug, 80),
    contactId: s(r.contactId, 80),
    solicitanteEmail: s(r.solicitanteEmail, 200),
    solicitanteNome: s(r.solicitanteNome, 200),
    subconta: s(r.subconta, 300),
    subcontas: Array.isArray(r.subcontas) ? r.subcontas.filter((x): x is string => typeof x === "string").slice(0, 20) : [],
    emailUsuario: opt(r.emailUsuario, 200),
    linkNome: opt(r.linkNome, 120),
    linkUrl: opt(r.linkUrl, 2000),
    telefone: opt(r.telefone, 40),
    empresa: opt(r.empresa, 200),
    produto: opt(r.produto, 120),
    resultado: opt(r.resultado, 1000),
    motivo: opt(r.motivo, 1000),
    hlStatus: typeof r.hlStatus === "number" ? r.hlStatus : undefined,
    by: opt(r.by, 60),
    tentativas: typeof r.tentativas === "number" ? r.tentativas : 0,
    avisado: opt(r.avisado, 80),
    avisadoEm: opt(r.avisadoEm, 40),
    createdAt,
    updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : createdAt,
  };
}
