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
import { createHash } from "crypto";
import { ACCOUNTS } from "./accounts";
import { getAgencyAccessToken } from "./agency";
import { getPitToken } from "./pit";
import { contactPedidoFields } from "./requests-recover";
import { appendLog, makeLogEntry, mutateState, stateConfigured } from "./state";

const HL_BASE = "https://services.leadconnectorhq.com";

export {
  DONE_FOLLOW_UP, doneReply, REQUEST_LABEL, REQUEST_STATUSES, REQUEST_TYPES, normalizeRequest, requestsConfigured, requestsSlug,
  type RequestStatus, type RequestType, type ServiceRequest,
} from "./requests-types";
import { doneReply, LOCATION_ID_RE, REQUEST_LABEL, requestsSlug, type RequestStatus, type RequestType, type ServiceRequest } from "./requests-types";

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
  telefone?: string;
  empresa?: string;
  produto?: string;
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
  const tipo = (
    tipoRaw.startsWith("acess") ? "acesso"
      : tipoRaw.startsWith("paus") ? "pausar"
        : tipoRaw.startsWith("link") ? "link"
          : tipoRaw.startsWith("stevo") ? "stevo"
            : ""
  ) as RequestType | "";
  if (!tipo) return { ok: false, error: "tipo must be acesso, pausar, link or stevo" };
  const contact_id = clean(src.contact_id ?? src.contactId, 80);
  const solicitante_email = clean(src.solicitante_email ?? src.email, 200).toLowerCase();
  const solicitante_nome = clean(src.solicitante_nome ?? src.full_name ?? src.name, 200);
  const subconta = clean(src.subconta ?? src.pedido_subconta ?? src.location ?? src.location_id, 300);
  const email_usuario = clean(src.email_usuario ?? src.pedido_email_usuario, 200).toLowerCase() || undefined;
  const link_nome = clean(src.link_nome ?? src.pedido_link_nome, 120) || undefined;
  const link_url = clean(src.link_url ?? src.pedido_link_url, 2000) || undefined;
  const telefone = clean(src.telefone ?? src.phone, 40) || undefined;
  const empresa = clean(src.empresa ?? src.company_name, 200) || undefined;
  const produto = clean(src.produto, 120) || undefined;
  if (!contact_id) return { ok: false, error: "contact_id is required" };
  if (!solicitante_email || !solicitante_email.includes("@")) return { ok: false, error: "solicitante_email is required" };
  return { ok: true, req: { tipo, contact_id, solicitante_email, solicitante_nome, subconta, email_usuario, link_nome, link_url, telefone, empresa, produto } };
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
    telefone: inc.telefone,
    empresa: inc.empresa,
    produto: inc.produto,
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

  if (r.tipo === "stevo") return executeStevo(r, cid);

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
    // 03/12: a API exige os dois booleanos (422 sem eles)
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

/* ------------------------------------------------------------------ */
/* Plano Start → Stevo (pedido do Lucas, 2026-12-04)                    */
/* ------------------------------------------------------------------ */
// Desenho: Shared/Central/ROTINA-PLANO-START.md. O workflow 03B da
// Comunidade manda tipo "stevo" na compra. O painel NÃO mexe na Stevo
// (isso é do De Bruyne, pelo MCP da Stevo): só acha a subconta do
// comprador pelo e-mail e, quando o De Bruyne devolve o link whitelabel
// permanente (update_request status novo com link_url), cria o menu
// "Whatsapp <Nome>" nessa subconta. Nada aqui compra, apaga ou repete
// token. Mensagem ao cliente só quando o pedido fica "feito" (regra 27:
// pelo workflow "Pedido respondido", WhatsApp da Comunidade).

export const STEVO_MAX_LOOKUPS = 3;

const STEVO_ICON = { name: "whatsapp", fontFamily: "fab" };

export function stevoMenuTitle(r: Pick<ServiceRequest, "linkNome" | "empresa" | "solicitanteNome">): string {
  if (r.linkNome && r.linkNome.trim().length >= 2) return r.linkNome.trim().slice(0, 60);
  const base = (r.empresa || r.solicitanteNome || "").trim().split(/\s+/)[0] || "";
  return (base ? `Whatsapp ${base}` : "Whatsapp").slice(0, 60);
}

export const STEVO_DONE_TEXT =
  "Seu WhatsApp está pronto para conectar. Na sua subconta, abra o menu Whatsapp na barra lateral. " +
  "No celular, abra o WhatsApp > Dispositivos conectados > Conectar um aparelho e leia o QR Code que aparece na tela. " +
  "Me avise aqui quando ler, que eu confiro a conexão.";

interface HLMenu {
  id?: string;
  title?: string;
  icon?: { name?: string };
  locations?: string[];
}

/** Menus do WhatsApp já existentes nesta subconta (para nunca duplicar). */
async function whatsappMenusFor(locationId: string): Promise<{ ok: boolean; menus: HLMenu[]; status: number }> {
  const out: HLMenu[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < 20; page++) {
    const x = await agency("GET", `/custom-menus/?limit=100&skip=${page * 100}`);
    if (x.status !== 200) return { ok: false, menus: [], status: x.status };
    const items = ((x.data as { customMenus?: HLMenu[] } | null)?.customMenus ?? []).filter((m) => m && typeof m === "object");
    let fresh = 0;
    for (const m of items) {
      const key = m.id ?? JSON.stringify(m);
      if (seen.has(key)) continue;
      seen.add(key);
      fresh++;
      if (m.icon?.name === "whatsapp" && Array.isArray(m.locations) && m.locations.includes(locationId)) out.push(m);
    }
    if (items.length < 100 || fresh === 0) break;
  }
  return { ok: true, menus: out, status: 200 };
}

async function executeStevo(r: ServiceRequest, cid: string): Promise<ExecOutcome> {
  // 1) subconta do comprador: a que o agente já informou, ou pelo e-mail
  let ids = r.subcontas.length ? r.subcontas : [];
  if (!ids.length) {
    const explicit = r.subconta.trim();
    const found = await findUser(r.solicitanteEmail, cid);
    if (found.status !== 200) {
      return { status: "falhou", motivo: `Busca de usuários na agência respondeu ${found.status}`, hlStatus: found.status, subcontas: [] };
    }
    const owned = found.user?.locationIds ?? [];
    if (explicit && LOCATION_ID_RE.test(explicit)) {
      if (!owned.includes(explicit)) {
        return { status: "pendente", motivo: `A subconta ${explicit} não tem ${r.solicitanteEmail} como usuário. Confirmar com o Lucas antes de configurar.`, subcontas: [] };
      }
      ids = [explicit];
    } else if (owned.length === 0) {
      const attempt = r.tentativas + 1;
      return {
        status: "pendente",
        motivo:
          attempt >= STEVO_MAX_LOOKUPS
            ? `Subconta de ${r.solicitanteEmail} ainda não existe depois de ${attempt} tentativas: conferir o SaaS Configurator e avisar o Lucas.`
            : `Subconta ainda não existe (tentativa ${attempt} de ${STEVO_MAX_LOOKUPS}; o SaaS Configurator pode demorar). Reexecutar com update_request status novo em 10 min.`,
        subcontas: [],
      };
    } else if (owned.length > 1) {
      return {
        status: "pendente",
        motivo: `${r.solicitanteEmail} é usuário de ${owned.length} subcontas (${owned.slice(0, 5).join(", ")}). Informar a do Plano Start com update_request status novo e subconta=<id>.`,
        subcontas: [],
      };
    } else {
      ids = owned;
    }
  }
  const loc = ids[0];

  // 2) sem link ainda: a configuração da Stevo é do De Bruyne
  if (!r.linkUrl) {
    return {
      status: "pendente",
      motivo: `Subconta ${loc} encontrada. Aguarda De Bruyne: Stevo pelo manual (seção 3) e depois update_request status novo com link_url = link whitelabel permanente.`,
      subcontas: [loc],
    };
  }

  // 3) link pronto: menu "Whatsapp <Nome>" só nesta subconta, sem duplicar
  const url = normalizeUrl(r.linkUrl);
  if (!url) return { status: "pendente", motivo: `link_url inválido: "${r.linkUrl}"`, subcontas: [loc] };
  const existing = await whatsappMenusFor(loc);
  if (!existing.ok) {
    return { status: "falhou", motivo: `Leitura dos menus respondeu ${existing.status}`, hlStatus: existing.status, subcontas: [loc] };
  }
  const title = stevoMenuTitle(r);
  if (existing.menus.length) {
    return {
      status: "pendente",
      motivo: `A subconta ${loc} já tem menu de WhatsApp (${existing.menus.map((m) => m.title || m.id).join(", ")}). Nada criado: conferir se o link é o novo; apagar ou trocar só com ordem do Lucas.`,
      subcontas: [loc],
    };
  }
  const body = {
    title,
    url,
    icon: STEVO_ICON,
    showOnCompany: false,
    showOnLocation: true,
    showToAllLocations: false,
    locations: [loc],
    openMode: "iframe",
    userRole: "all",
    allowCamera: false,
    allowMicrophone: false,
  };
  let x = await agency("POST", "/custom-menus", body);
  if (x.status === 404) x = await agency("POST", "/custom-menus/", body);
  if (x.status < 200 || x.status >= 300) {
    return { status: "falhou", motivo: `Criar menu "${title}" respondeu ${x.status}: ${short(x.data)}`, hlStatus: x.status, subcontas: [loc] };
  }
  return { status: "feito", resultado: STEVO_DONE_TEXT, hlStatus: x.status, subcontas: [loc] };
}

/** Tarefa P1 que acompanha um pedido stevo (dono De Bruyne, apoio Tite). */
export function stevoTaskDraft(r: ServiceRequest) {
  const who = r.empresa || r.solicitanteNome || r.solicitanteEmail;
  return {
    title: `Stevo: ${who}`.slice(0, 300),
    priority: 1 as const,
    project: r.slug,
    note: [
      `Pedido ${r.id} (Plano Start). Dono: De Bruyne (skill stevo-whatsapp). Apoio: Tite (cliente, só WhatsApp da Comunidade, regra 27).`,
      `Comprador: ${r.solicitanteEmail}${r.telefone ? ` · ${r.telefone}` : ""}.`,
      r.subcontas.length ? `Subconta: ${r.subcontas[0]}.` : `Subconta: ${r.motivo ?? "não encontrada ainda"}.`,
      "Nunca repetir token, nunca comprar vaga ou plano, nunca apagar instância ou menu sem ordem do Lucas.",
    ].join(" ").slice(0, 2000),
    supportTicket: false,
    definitiveSolution: false,
    origin: "agent" as const,
    by: "painel",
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
  if (r.status === "feito" && r.resultado) return doneReply(r.resultado, r.tipo);
  return baseReply(r);
}

/**
 * Texto sem a pergunta final. É o que entra na chave do aviso (noticeKey),
 * para um pedido já avisado antes da pergunta (2026-12-04) não receber a
 * mesma mensagem de novo só porque o texto ganhou a frase.
 */
function baseReply(r: ServiceRequest): string {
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
// workflow "Pedido respondido" (ação WhatsApp nativa da HighLevel com
// {{contact.pedido_resposta}}; desde 2026-12-04, regra 27: nunca ação SMS,
// que sai como torpedo). O callback Inbound Webhook fica como reserva.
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
      // pedido_tipo vai SEMPRE junto, no mesmo PUT e antes de inscrever no
      // workflow: o "Pedido respondido" decide template (stevo) x texto livre
      // por ele, e nunca lê um valor herdado de pedido antigo (2026-12-04).
      body: JSON.stringify({
        customFields: [
          { key: "pedido_resposta", field_value: replyFor(r) },
          { key: "pedido_tipo", field_value: r.tipo },
        ],
      }),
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

/**
 * Relê os campos pedido_* do contato na Comunidade (pedido incompleto, C-01).
 * Devolve {} se não der para ler; nunca lança.
 */
export async function readContactPedido(contactId: string): Promise<Record<string, string>> {
  const a = ACCOUNTS.find((x) => x.slug === requestsSlug());
  if (!a || !contactId) return {};
  const pit = await getPitToken(a);
  if (!pit) return {};
  try {
    const res = await fetch(`${HL_BASE}/contacts/${encodeURIComponent(contactId)}`, {
      headers: { Authorization: `Bearer ${pit}`, Version: "2021-07-28", Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return {};
    return contactPedidoFields(await res.json());
  } catch {
    return {};
  }
}

/** Pedido stevo só fala com o cliente quando fica pronto (o resto é do Tite). */
export function shouldNotify(r: Pick<ServiceRequest, "tipo" | "status">): boolean {
  return r.tipo !== "stevo" || r.status === "feito";
}

/** Chave do aviso: mesmo status + mesmo texto = mesma mensagem ao cliente. */
export function noticeKey(r: ServiceRequest): string {
  return `${r.status}:${createHash("sha256").update(baseReply(r)).digest("hex").slice(0, 16)}`;
}

// UM AVISO POR RESULTADO (2026-12-04): o pedido do Kauan foi fechado duas
// vezes em 15 s (reexecução + fechamento manual) e o cliente recebeu a
// mesma mensagem duas vezes. Agora o pedido guarda a chave do último aviso
// (avisado) e um novo aviso só sai se o status ou o texto mudar. Se o
// envio falhar, a chave é liberada para a próxima tentativa.
async function claimNotice(id: string, key: string): Promise<"claimed" | "duplicate" | "unknown"> {
  if (!stateConfigured()) return "unknown";
  let out: "claimed" | "duplicate" | "unknown" = "unknown";
  try {
    await mutateState((s) => {
      const x = s.requests.find((v) => v.id === id);
      if (!x) return;
      if (x.avisado === key) { out = "duplicate"; return; }
      x.avisado = key;
      x.avisadoEm = new Date().toISOString();
      out = "claimed";
    });
  } catch {
    out = "unknown"; // armazenamento sem resposta: avisa mesmo assim (silêncio é pior)
  }
  return out;
}

async function releaseNotice(id: string, key: string): Promise<void> {
  try {
    await mutateState((s) => {
      const x = s.requests.find((v) => v.id === id);
      if (x && x.avisado === key) { x.avisado = undefined; x.avisadoEm = undefined; }
    });
  } catch { /* fica marcado; no pior caso um aviso a menos, nunca dois */ }
}

export async function notifyHighLevel(r: ServiceRequest): Promise<boolean> {
  if (!shouldNotify(r)) return false;
  const key = noticeKey(r);
  const claim = await claimNotice(r.id, key);
  if (claim === "duplicate") return false;
  const sent = await deliverNotice(r);
  if (!sent && claim === "claimed") await releaseNotice(r.id, key);
  return sent;
}

async function deliverNotice(r: ServiceRequest): Promise<boolean> {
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
