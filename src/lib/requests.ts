// PEDIDOS SAAS DA COMUNIDADE (pedido do Lucas, 2026-12-03): quando um
// membro pede na Conversation AI da Comunidade "me dá acesso", "pausa
// minha conta" ou "cria um link personalizado", o workflow da HighLevel
// manda um webhook para /api/requests e ESTE módulo executa o pedido
// pela API de agência da HighLevel (token de empresa do Supabase,
// src/lib/agency.ts), sem ninguém abrir o navegador e sem agente ver
// chave. O agente do OpenBot (HighLevel Implementation Specialist) só
// entra no que o código não resolveu (status "pendente" ou "falhou"),
// pelas ferramentas list_requests / update_request do MCP.
//
// Regra de segurança (não negociável): o pedido só executa se o e-mail
// de quem pediu for usuário da subconta pedida (GET /users/search da
// agência). Sem isso, qualquer membro da Comunidade poderia pausar ou
// abrir a conta de outro. Quem não é dono cai em "pendente" com o
// motivo, para o agente ou o Lucas decidirem.
//
// Desenho completo: Shared/Central/PEDIDOS-SAAS.md.
import { ACCOUNTS } from "./accounts";
import { getAgencyAccessToken } from "./agency";
import { getPitToken } from "./pit";
import { appendLog, makeLogEntry, mutateState, stateConfigured } from "./state";

const HL_BASE = "https://services.leadconnectorhq.com";

export {
  REQUEST_LABEL, REQUEST_STATUSES, REQUEST_TYPES, normalizeRequest, requestsConfigured, requestsSlug,
  type RequestStatus, type RequestType, type ServiceRequest,
} from "./requests-types";
import { LOCATION_ID_RE, REQUEST_LABEL, requestsSlug, type RequestStatus, type RequestType, type ServiceRequest } from "./requests-types";

/* ------------------------------------------------------------------ */
/* Entrada do webhook                                                  */
/* ------------------------------------------------------------------ */

export interface IncomingRequest {
  tipo: RequestType;
  contact_id: string;
  solicitante_email: string;
  solicitante_nome: string;
  subconta: string;
  email_usuario?: string;
  link_nome?: string;
  link_url?: string;
}

function clean(v: unknown, max: number): string {
  if (typeof v !== "string") return "";
  return v.replace(/[\x00-\x1f]/g, " ").trim().slice(0, max);
}

/**
 * Aceita o corpo plano do webhook OU o formato customData da HighLevel.
 * Os campos do workflow "Pedido de serviço" podem vir com o prefixo
 * pedido_ (pedido_tipo, pedido_subconta, pedido_email_usuario,
 * pedido_link_nome, pedido_link_url): os dois nomes valem.
 */
export function parseIncoming(raw: unknown): { ok: true; req: IncomingRequest } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "JSON body required" };
  const o = raw as Record<string, unknown>;
  const src = (o.customData && typeof o.customData === "object" ? { ...o, ...(o.customData as object) } : o) as Record<string, unknown>;
  const tipoRaw = clean(src.tipo ?? src.pedido_tipo, 20).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const tipo = (tipoRaw.startsWith("acess") ? "acesso" : tipoRaw.startsWith("paus") ? "pausar" : tipoRaw.startsWith("link") ? "link" : "") as RequestType | "";
  if (!tipo) return { ok: false, error: "tipo must be acesso, pausar or link" };
  const contact_id = clean(src.contact_id ?? src.contactId, 80);
  const solicitante_email = clean(src.solicitante_email ?? src.email, 200).toLowerCase();
  const solicitante_nome = clean(src.solicitante_nome ?? src.full_name ?? src.name, 200);
  const subconta = clean(src.subconta ?? src.pedido_subconta ?? src.location ?? src.location_id, 300);
  const email_usuario = clean(src.email_usuario ?? src.pedido_email_usuario, 200).toLowerCase() || undefined;
  const link_nome = clean(src.link_nome ?? src.pedido_link_nome, 120) || undefined;
  const link_url = clean(src.link_url ?? src.pedido_link_url, 2000) || undefined;
  if (!contact_id) return { ok: false, error: "contact_id is required" };
  if (!solicitante_email || !solicitante_email.includes("@")) return { ok: false, error: "solicitante_email is required" };
  return { ok: true, req: { tipo, contact_id, solicitante_email, solicitante_nome, subconta, email_usuario, link_nome, link_url } };
}

export function makeRequest(inc: IncomingRequest): ServiceRequest {
  const now = new Date().toISOString();
  return {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    tipo: inc.tipo,
    status: "novo",
    slug: requestsSlug(),
    contactId: inc.contact_id,
    solicitanteEmail: inc.solicitante_email,
    solicitanteNome: inc.solicitante_nome,
    subconta: inc.subconta,
    subcontas: [],
    emailUsuario: inc.email_usuario,
    linkNome: inc.link_nome,
    linkUrl: inc.link_url,
    tentativas: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/* ------------------------------------------------------------------ */
/* Chamadas de agência                                                 */
/* ------------------------------------------------------------------ */

interface HLResult {
  status: number;
  data: unknown;
}

async function agency(method: string, path: string, body?: unknown): Promise<HLResult> {
  const tok = await getAgencyAccessToken();
  if (!tok.ok) return { status: tok.reason === "not_connected" ? 409 : 502, data: { error: `agency ${tok.reason}` } };
  // /custom-menus também exige Version v3 (teste de 03/12: com 2021-07-28 a API
  // respondeu 404 e o pedido de link caiu em "falhou").
  const version = path.startsWith("/saas/") || path.startsWith("/custom-menus") ? "v3" : "2021-07-28";
  const init: RequestInit = {
    method,
    headers: {
      Authorization: `Bearer ${tok.accessToken}`,
      Version: version,
      Accept: "application/json",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(30000),
  };
  if (body !== undefined && method !== "GET") {
    (init.headers as Record<string, string>)["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(`${HL_BASE}${path}`, init);
    const text = await res.text();
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { raw: text.slice(0, 500) };
    }
    return { status: res.status, data };
  } catch {
    return { status: 0, data: { error: "HighLevel did not answer" } };
  }
}

function companyId(): string | null {
  return process.env.HL_COMPANY_ID || null;
}

interface HLUser {
  id: string;
  email: string;
  firstName?: string;
  lastName?: string;
  locationIds: string[];
}

function userFrom(raw: unknown): HLUser | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  const id = typeof u.id === "string" ? u.id : typeof u._id === "string" ? u._id : "";
  const email = typeof u.email === "string" ? u.email.toLowerCase() : "";
  if (!id || !email) return null;
  const roles = (u.roles && typeof u.roles === "object" ? u.roles : {}) as Record<string, unknown>;
  const locationIds = Array.isArray(roles.locationIds) ? roles.locationIds.filter((x): x is string => typeof x === "string") : [];
  return {
    id,
    email,
    firstName: typeof u.firstName === "string" ? u.firstName : undefined,
    lastName: typeof u.lastName === "string" ? u.lastName : undefined,
    locationIds,
  };
}

/** Usuário da agência com exatamente este e-mail (null se não existe). */
async function findUser(email: string, cid: string): Promise<{ user: HLUser | null; status: number }> {
  const q = `companyId=${encodeURIComponent(cid)}&query=${encodeURIComponent(email)}&limit=50`;
  const r = await agency("GET", `/users/search?${q}`);
  if (r.status !== 200) return { user: null, status: r.status };
  const d = r.data as { users?: unknown[] } | null;
  const users = Array.isArray(d?.users) ? d!.users.map(userFrom).filter((u): u is HLUser => u !== null) : [];
  return { user: users.find((u) => u.email === email.toLowerCase()) ?? null, status: 200 };
}

async function locationName(id: string): Promise<string> {
  const r = await agency("GET", `/locations/${encodeURIComponent(id)}`);
  const d = r.data as { location?: { name?: string } } | null;
  return typeof d?.location?.name === "string" ? d.location.name : "";
}

/**
 * Resolve a subconta pedida para IDs QUE SÃO do solicitante. Aceita o
 * ID (o da URL /location/<id>), o nome exato ou parte do nome, e uma
 * lista separada por vírgula. Devolve pendente quando não dá para
 * decidir sem gente.
 */
async function resolveOwnedLocations(
  requested: string,
  requesterEmail: string,
  cid: string,
): Promise<{ ok: true; ids: string[] } | { ok: false; status: RequestStatus; motivo: string; hlStatus?: number }> {
  const found = await findUser(requesterEmail, cid);
  if (found.status !== 200) {
    return { ok: false, status: "falhou", motivo: `Busca de usuários na agência respondeu ${found.status}`, hlStatus: found.status };
  }
  if (!found.user) {
    return { ok: false, status: "pendente", motivo: `O e-mail ${requesterEmail} não é usuário de nenhuma subconta da agência` };
  }
  const owned = found.user.locationIds;
  if (owned.length === 0) {
    return { ok: false, status: "pendente", motivo: `O usuário ${requesterEmail} existe mas não tem subconta` };
  }
  const parts = requested.split(/[,\n;]/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) {
    if (owned.length === 1) return { ok: true, ids: owned };
    return { ok: false, status: "pendente", motivo: `Subconta não informada e o solicitante tem ${owned.length} subcontas` };
  }
  const ids: string[] = [];
  let names: { id: string; name: string }[] | null = null;
  for (const p of parts) {
    if (LOCATION_ID_RE.test(p) && owned.includes(p)) {
      ids.push(p);
      continue;
    }
    if (LOCATION_ID_RE.test(p) && !owned.includes(p) && !/\s/.test(p) && p.length >= 18) {
      return { ok: false, status: "pendente", motivo: `A subconta ${p} não pertence a ${requesterEmail}` };
    }
    if (!names) {
      names = [];
      for (const id of owned.slice(0, 20)) names.push({ id, name: await locationName(id) });
    }
    const needle = p.toLowerCase();
    const hits = names.filter((n) => n.name.toLowerCase() === needle);
    const loose = hits.length ? hits : names.filter((n) => n.name.toLowerCase().includes(needle));
    if (loose.length === 1) ids.push(loose[0].id);
    else if (loose.length === 0) {
      return { ok: false, status: "pendente", motivo: `Nenhuma subconta de ${requesterEmail} se chama "${p}" (tem: ${names.map((n) => n.name || n.id).join(", ")})` };
    } else {
      return { ok: false, status: "pendente", motivo: `"${p}" bate com ${loose.length} subcontas de ${requesterEmail}: ${loose.map((n) => n.name).join(", ")}` };
    }
  }
  return { ok: true, ids: [...new Set(ids)] };
}

function strongPassword(): string {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghijkmnopqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%&*?";
  const all = upper + lower + digits + symbols;
  const pick = (set: string) => set[Math.floor(Math.random() * set.length)];
  const chars = [pick(upper), pick(lower), pick(digits), pick(symbols)];
  while (chars.length < 16) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

function nameFromEmail(email: string): { firstName: string; lastName: string } {
  const local = email.split("@")[0] || "usuario";
  const bits = local.split(/[._-]+/).filter(Boolean);
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
  return { firstName: cap(bits[0] || "Usuario"), lastName: cap(bits[1] || "SAAZID") };
}

function normalizeUrl(u: string): string | null {
  let s = u.trim();
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const url = new URL(s);
    if (!/^https?:$/.test(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Execução                                                            */
/* ------------------------------------------------------------------ */

export interface ExecOutcome {
  status: RequestStatus;
  resultado?: string;
  motivo?: string;
  hlStatus?: number;
  subcontas: string[];
}

/** Executa UM pedido pela API de agência. Nunca lança; devolve o resultado. */
export async function executeRequest(r: ServiceRequest): Promise<ExecOutcome> {
  const cid = companyId();
  if (!cid) return { status: "falhou", motivo: "HL_COMPANY_ID não configurado no Vercel", subcontas: r.subcontas };

  const resolved = r.subcontas.length
    ? ({ ok: true, ids: r.subcontas } as const)
    : await resolveOwnedLocations(r.subconta, r.solicitanteEmail, cid);
  if (!resolved.ok) return { status: resolved.status, motivo: resolved.motivo, hlStatus: resolved.hlStatus, subcontas: [] };
  const ids = resolved.ids;

  if (r.tipo === "pausar") {
    const done: string[] = [];
    for (const id of ids) {
      const x = await agency("POST", `/saas/pause/${encodeURIComponent(id)}`, { paused: true, companyId: cid });
      if (x.status < 200 || x.status >= 300) {
        return { status: "falhou", motivo: `Pausar ${id} respondeu ${x.status}: ${short(x.data)}`, hlStatus: x.status, subcontas: ids };
      }
      done.push(id);
    }
    return {
      status: "feito",
      resultado: done.length === 1 ? "Sua conta foi pausada. Para reativar, é só pedir aqui." : `${done.length} subcontas foram pausadas. Para reativar, é só pedir aqui.`,
      hlStatus: 201,
      subcontas: ids,
    };
  }

  if (r.tipo === "acesso") {
    const email = (r.emailUsuario || "").toLowerCase();
    if (!email.includes("@")) return { status: "pendente", motivo: "E-mail do usuário não informado", subcontas: ids };
    const found = await findUser(email, cid);
    if (found.status !== 200) return { status: "falhou", motivo: `Busca de usuário respondeu ${found.status}`, hlStatus: found.status, subcontas: ids };
    if (found.user) {
      const union = [...new Set([...found.user.locationIds, ...ids])];
      const x = await agency("PUT", `/users/${encodeURIComponent(found.user.id)}`, { locationIds: union });
      if (x.status < 200 || x.status >= 300) {
        return { status: "falhou", motivo: `Atualizar usuário respondeu ${x.status}: ${short(x.data)}`, hlStatus: x.status, subcontas: ids };
      }
      return {
        status: "feito",
        resultado: `${email} já tinha login e agora tem acesso também a ${ids.length === 1 ? "esta subconta" : `${ids.length} subcontas`}. Entra com a senha de sempre.`,
        hlStatus: x.status,
        subcontas: ids,
      };
    }
    const nm = nameFromEmail(email);
    const x = await agency("POST", "/users/", {
      companyId: cid,
      email,
      password: strongPassword(),
      type: "account",
      role: "admin",
      locationIds: ids,
      firstName: nm.firstName,
      lastName: nm.lastName,
    });
    if (x.status < 200 || x.status >= 300) {
      return { status: "falhou", motivo: `Criar usuário respondeu ${x.status}: ${short(x.data)}`, hlStatus: x.status, subcontas: ids };
    }
    return {
      status: "feito",
      resultado: `Acesso criado para ${email}. Na tela de login, clique em "Esqueci a senha" com esse e-mail para definir a senha.`,
      hlStatus: x.status,
      subcontas: ids,
    };
  }

  // link personalizado
  const url = r.linkUrl ? normalizeUrl(r.linkUrl) : null;
  if (!url) return { status: "pendente", motivo: `URL do link inválida ou ausente: "${r.linkUrl ?? ""}"`, subcontas: ids };
  const title = (r.linkNome || "").trim();
  if (title.length < 2) return { status: "pendente", motivo: "Nome do link não informado", subcontas: ids };
  const linkBody = {
    title: title.slice(0, 60),
    url,
    icon: { name: "link", fontFamily: "fas" },
    showOnCompany: false,
    showOnLocation: true,
    showToAllLocations: false,
    locations: ids,
    openMode: "iframe",
    userRole: "all",
    // 03/12: a API exige estes dois booleanos (422 "allowCamera must be a
    // boolean", "allowMicrophone must be a boolean"). O link não usa câmera
    // nem microfone.
    allowCamera: false,
    allowMicrophone: false,
  };
  // 03/12: "/custom-menus/" respondeu 404 com corpo vazio (Version 2021-07-28 e
  // v3). A doc pública mostra o caminho SEM barra final; tenta os dois.
  let x = await agency("POST", "/custom-menus", linkBody);
  if (x.status === 404) x = await agency("POST", "/custom-menus/", linkBody);
  if (x.status < 200 || x.status >= 300) {
    return { status: "falhou", motivo: `Criar link respondeu ${x.status}: ${short(x.data)}`, hlStatus: x.status, subcontas: ids };
  }
  return {
    status: "feito",
    resultado: `O link "${title}" foi criado no menu da sua subconta. Pode ser preciso recarregar a página para ele aparecer.`,
    hlStatus: x.status,
    subcontas: ids,
  };
}

function short(data: unknown): string {
  try {
    const s = JSON.stringify(data);
    return s.length > 160 ? `${s.slice(0, 160)}…` : s;
  } catch {
    return "";
  }
}

/* ------------------------------------------------------------------ */
/* Gravação, log e resposta ao cliente                                 */
/* ------------------------------------------------------------------ */

/** Aplica o resultado ao pedido no estado e registra no log do painel. */
export async function applyOutcome(id: string, out: ExecOutcome, by: string): Promise<ServiceRequest | null> {
  if (!stateConfigured()) return null;
  let updated: ServiceRequest | null = null;
  await mutateState((s) => {
    const r = s.requests.find((x) => x.id === id);
    if (!r) return;
    r.status = out.status;
    r.resultado = out.resultado;
    r.motivo = out.motivo;
    r.hlStatus = out.hlStatus;
    if (out.subcontas.length) r.subcontas = out.subcontas;
    r.tentativas += 1;
    r.by = by;
    r.updatedAt = new Date().toISOString();
    updated = { ...r };
  });
  if (updated) {
    const u = updated as ServiceRequest;
    const a = ACCOUNTS.find((x) => x.slug === u.slug);
    await appendLog(
      makeLogEntry({
        slug: u.slug,
        account: a?.name ?? u.slug,
        action: "agent",
        by,
        kind: "log",
        status: u.status === "feito" ? "completed" : "pending",
        title: `Pedido SaaS ${REQUEST_LABEL[u.tipo]} de ${u.solicitanteEmail}: ${u.status}`.slice(0, 300),
        detail: (u.motivo ?? u.resultado ?? "").slice(0, 500),
      }),
    );
  }
  return updated;
}

/** Texto que a HighLevel manda de volta ao cliente, por status. */
export function replyFor(r: ServiceRequest): string {
  if (r.status === "feito" && r.resultado) return r.resultado;
  if (r.status === "pendente") return "Recebi seu pedido, mas preciso confirmar um detalhe com a equipe. Te respondo aqui em breve.";
  if (r.status === "falhou") return "Recebi seu pedido, mas deu um erro ao executar. A equipe já foi avisada e te responde aqui.";
  if (r.status === "cancelado") return "Seu pedido foi cancelado pela equipe. Se precisar, é só pedir de novo.";
  return "Recebi seu pedido e já estou executando.";
}

/**
 * Devolve o resultado à HighLevel pelo Inbound Webhook do workflow
 * "Pedido respondido" (env REQUESTS_CALLBACK_URL). É a HighLevel que
 * fala com o cliente, nunca este servidor nem um agente. Sem a env,
 * não faz nada (e o painel ainda mostra tudo).
 */
// Resposta ao cliente (ajuste 2 de 2026-12-03, depois do segundo teste):
// a mensagem NÃO pode sair como mensagem manual pela API: o agente de
// suporte da Comunidade dorme por 1 h quando recebe "mensagem manual"
// (Timing & Pacing › Send bot to sleep › Manual Message), e o membro fica
// sem IA. Mensagem de WORKFLOW não pausa o bot. Então o painel grava a
// resposta no campo do contato pedido_resposta e inscreve o contato no
// workflow "Pedido respondido" (ação SMS = WhatsApp via Wazzy com
// {{contact.pedido_resposta}}). O callback Inbound Webhook fica como reserva.
const REPLY_WORKFLOW_ID = process.env.REQUESTS_REPLY_WORKFLOW_ID || "a9cc5cf9-773e-4074-b6c8-3ed16c79e270";

async function sendViaWorkflow(r: ServiceRequest): Promise<boolean> {
  if (!r.contactId) return false;
  const a = ACCOUNTS.find((x) => x.slug === requestsSlug());
  if (!a) return false;
  const pit = await getPitToken(a);
  if (!pit) return false;
  const headers = {
    Authorization: `Bearer ${pit}`,
    Version: "2021-07-28",
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  try {
    const put = await fetch(`${HL_BASE}/contacts/${encodeURIComponent(r.contactId)}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ customFields: [{ key: "pedido_resposta", field_value: replyFor(r) }] }),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
    if (!put.ok) return false;
    const add = await fetch(`${HL_BASE}/contacts/${encodeURIComponent(r.contactId)}/workflow/${REPLY_WORKFLOW_ID}`, {
      method: "POST",
      headers,
      body: JSON.stringify({}),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    });
    return add.ok;
  } catch {
    return false;
  }
}

export async function notifyHighLevel(r: ServiceRequest): Promise<boolean> {
  if (await sendViaWorkflow(r)) return true;
  const url = process.env.REQUESTS_CALLBACK_URL;
  if (!url) return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contact_id: r.contactId,
        email: r.solicitanteEmail,
        tipo: r.tipo,
        status: r.status,
        mensagem: replyFor(r),
        request_id: r.id,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
