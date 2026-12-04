// Snapshots de analytics que NÃO vêm do HighLevel: GA4 e Search
// Console (via Composio), redes sociais (Instagram, Threads e Páginas
// do Facebook, via conectores) e YouTube do SAAZID (via Composio).
//
// Arquitetura (plano da Fase 3 + ordem do Lucas, 2026-11-22): os CLIs
// e o Composio rodam no ambiente da Muse, não no Vercel. Um coletor
// do lado da Muse lê essas fontes e grava os snapshots aqui, via
// POST /api/collector/ingest (protegido pelo COLLECTOR_SECRET). O
// painel só LÊ este documento. Documento próprio no Blob,
// `analytics-state.json`, separado do panel-state.json para a coleta
// externa nunca disputar escrita com as ações do painel.
//
// Regra de honestidade: snapshot ausente ou fonte vazia aparece na
// tela como pendência ("sem fonte de analytics", "GA4 conectado, sem
// dados no período"), nunca como número inventado.

import { put } from "@vercel/blob";
import { readJsonBlob } from "./blobread";
import { mergeReputation, normalizeReputation, type ReputationSnapshot } from "./reputation";

export interface Ga4Snapshot {
  sessions28: number;
  users28: number;
  views28: number;
  sessionsPrev28: number;
  usersPrev28: number;
  viewsPrev28: number;
  /** Sessões por dia, últimos 28 dias, do mais antigo ao mais novo. */
  byDay: number[];
  channels: { name: string; sessions: number }[];
  /** Quantas propriedades GA4 foram somadas neste número. */
  properties: number;
  /** false quando o GA4 respondeu, mas sem nenhuma linha no período. */
  hasData: boolean;
}

/**
 * GA4 que pode virar número na tela (04/12/2026, OK do Lucas): só com
 * hasData true e pelo menos 1 propriedade. hasData false ou properties 0
 * = "sem dado", nunca um 0 apresentado como real.
 */
export function ga4Usable(g?: Ga4Snapshot | null): g is Ga4Snapshot {
  return Boolean(g && g.hasData && g.properties > 0);
}

/** Valida o GA4 enviado por um agente (ingest_metrics); null se inválido. */
export function parseAgentGa4(raw: unknown): Ga4Snapshot | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
  const req = ["sessions28", "users28", "sessionsPrev28", "usersPrev28"].map((k) => n(o[k]));
  if (req.some((v) => v === null)) return null;
  const properties = n(o.properties);
  if (!properties) return null;
  const byDay = Array.isArray(o.byDay) ? o.byDay.map(n).filter((v): v is number => v !== null).slice(-28) : [];
  const channels = Array.isArray(o.channels)
    ? o.channels
        .map((c) => (c && typeof c === "object" ? (c as Record<string, unknown>) : null))
        .filter((c): c is Record<string, unknown> => c !== null && typeof c.name === "string" && n(c.sessions) !== null)
        .map((c) => ({ name: String(c.name).slice(0, 60), sessions: n(c.sessions) as number }))
        .slice(0, 20)
    : [];
  return {
    sessions28: req[0]!, users28: req[1]!, sessionsPrev28: req[2]!, usersPrev28: req[3]!,
    views28: n(o.views28) ?? 0, viewsPrev28: n(o.viewsPrev28) ?? 0,
    byDay, channels, properties,
    hasData: o.hasData === true,
  };
}

export interface GscSnapshot {
  clicks28: number;
  impressions28: number;
  ctr28: number; // 0..1
  position28: number;
  topQueries: { query: string; clicks: number; impressions: number; position: number }[];
  /** Quantos sites (domínios) foram somados. */
  sites: number;
}

export interface SiteSnapshot {
  collectedAt: string; // ISO
  ga4?: Ga4Snapshot;
  gsc?: GscSnapshot;
}

export interface SocialCard {
  network: "instagram" | "threads" | "facebook";
  /** @handle ou nome da Página. */
  handle: string;
  /** Marca dona do cartão (agrupamento na página Social). */
  brand: string;
  /** Conta do painel à qual a marca pertence, quando existe. */
  accountSlug?: string;
  followers: number | null;
  followersDelta28: number | null;
  views28: number | null;
  interactions28: number | null;
  profileVisits28: number | null;
  note?: string;
}

export interface SocialSnapshot {
  collectedAt: string; // ISO
  cards: SocialCard[];
}

export interface YoutubeVideo {
  id: string;
  title: string;
  publishedAt: string; // ISO
  views: number | null;
  likes: number | null;
  comments: number | null;
  thumb: string | null;
}

export interface YoutubeSnapshot {
  collectedAt: string; // ISO
  channelId: string;
  handle: string;
  title: string;
  subscribers: number | null;
  totalViews: number | null;
  videoCount: number | null;
  recentVideos: YoutubeVideo[];
  /** Pontos diários para os deltas de 7d/30d (um por dia de coleta). */
  history: { date: string; subscribers: number | null; totalViews: number | null }[];
  /** Erro da última tentativa (ex.: cota da API), quando houve. */
  error?: string;
}

/**
 * Snapshot do Stripe (etapa 5 da spec 2.0): MRR e assinaturas das
 * duas contas do Lucas, coletados pelo collect_stripe.py via o
 * conector Stripe conectado no ambiente da Muse. Valores de MRR
 * ficam NA MOEDA DA CONTA (BRL e USD nunca são somados). O histórico
 * diário de MRR nasce junto: é ele que um dia alimenta NRR e a
 * quebra novo/expansão/contração/churn; até lá, nada é estimado.
 */
export interface StripeAccountSnapshot {
  /** "brasil" | "international" */
  key: string;
  name: string;
  accountId: string;
  currency: string; // "BRL" | "USD"
  activeSubscriptions: number;
  trialingSubscriptions: number;
  pastDueSubscriptions: number;
  /** MRR normalizado para o mês, na moeda da conta (unidades, não centavos). */
  mrr: number;
  newSubscriptions30d: number;
  canceledSubscriptions30d: number;
}

export interface StripeSnapshot {
  collectedAt: string; // ISO
  accounts: StripeAccountSnapshot[];
  /** Um ponto por dia de coleta: MRR por conta, para o histórico. */
  history: { date: string; mrrByAccount: Record<string, number> }[];
  /** Erro da última tentativa (ex.: conector pedindo reautorização). */
  error?: string;
}

export interface AnalyticsState {
  sites: Record<string, SiteSnapshot>;
  social?: SocialSnapshot;
  youtube?: Record<string, YoutubeSnapshot>;
  stripe?: StripeSnapshot;
  /** Avaliações do Google por conta (slug), coletadas do Google Business Profile. Ver lib/reputation.ts. */
  reputation?: Record<string, ReputationSnapshot>;
}

const ANALYTICS_PATH = "analytics-state.json";

function emptyAnalytics(): AnalyticsState {
  return { sites: {} };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalize(raw: unknown): AnalyticsState {
  const s = emptyAnalytics();
  if (!isObj(raw)) return s;
  if (isObj(raw.sites)) {
    for (const [k, v] of Object.entries(raw.sites)) {
      if (isObj(v) && typeof v.collectedAt === "string") s.sites[k] = v as unknown as SiteSnapshot;
    }
  }
  if (isObj(raw.social) && Array.isArray(raw.social.cards)) {
    s.social = raw.social as unknown as SocialSnapshot;
  }
  if (isObj(raw.youtube)) {
    s.youtube = {};
    for (const [k, v] of Object.entries(raw.youtube)) {
      if (isObj(v) && typeof v.collectedAt === "string") s.youtube[k] = v as unknown as YoutubeSnapshot;
    }
  }
  if (isObj(raw.stripe) && typeof raw.stripe.collectedAt === "string") {
    s.stripe = raw.stripe as unknown as StripeSnapshot;
  }
  if (isObj(raw.reputation)) {
    s.reputation = {};
    for (const [k, v] of Object.entries(raw.reputation)) {
      const snap = normalizeReputation(v);
      if (snap) s.reputation[k] = snap;
    }
  }
  return s;
}

export function analyticsConfigured(): boolean {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

/** Leitura fresca. Documento inexistente = vazio; qualquer outra falha
 * LANÇA (nunca devolve vazio por engano: ver blobread.ts). */
async function readRemote(): Promise<AnalyticsState> {
  if (!analyticsConfigured()) return emptyAnalytics();
  const raw = await readJsonBlob(ANALYTICS_PATH);
  return raw === null ? emptyAnalytics() : normalize(raw);
}

let memCache: { at: number; state: AnalyticsState } | null = null;
const MEM_TTL_MS = 60_000;

/** Estado atual dos snapshots; maxAgeMs 0 força leitura fresca. */
export async function getAnalytics(maxAgeMs = MEM_TTL_MS): Promise<AnalyticsState> {
  if (memCache && Date.now() - memCache.at < maxAgeMs) return memCache.state;
  let s: AnalyticsState;
  try {
    s = await readRemote();
  } catch (e) {
    if (memCache) return memCache.state; // mostra o último estado bom
    throw e;
  }
  memCache = { at: Date.now(), state: s };
  return s;
}

/**
 * Grava a coleta nova por cima da anterior, com a mesma disciplina do
 * panel-state: confere um nonce após escrever e tenta de novo se outra
 * escrita atropelar. A fusão é por chave: sites por slug, social
 * inteiro, youtube por slug (com o histórico preservado e o ponto do
 * dia acrescentado).
 */
export async function ingestAnalytics(payload: Partial<AnalyticsState>): Promise<AnalyticsState> {
  let last = await readRemote();
  for (let attempt = 0; attempt < 3; attempt++) {
    const working = normalize(JSON.parse(JSON.stringify(last)));
    if (payload.sites) {
      for (const [k, v] of Object.entries(payload.sites)) {
        if (!v) continue;
        // Fusão por sub-bloco: uma coleta parcial (só GA4 ou só GSC)
        // não pode apagar o bloco que ela não coletou.
        const prev = working.sites[k];
        working.sites[k] = {
          collectedAt: v.collectedAt,
          ga4: v.ga4 ?? prev?.ga4,
          gsc: v.gsc ?? prev?.gsc,
        };
      }
    }
    if (payload.stripe) {
      // Mesmo padrão do YouTube: coleta que falhou (erro, sem contas)
      // mantém as últimas contas boas e anota o erro; coleta boa
      // acrescenta o ponto do dia ao histórico de MRR.
      const prev = working.stripe;
      const history: StripeSnapshot["history"] = [...(prev?.history ?? [])];
      const accounts = payload.stripe.accounts.length ? payload.stripe.accounts : prev?.accounts ?? [];
      if (payload.stripe.accounts.length) {
        const today = payload.stripe.collectedAt.slice(0, 10);
        const point = {
          date: today,
          mrrByAccount: Object.fromEntries(payload.stripe.accounts.map((x) => [x.key, x.mrr])),
        };
        const idx = history.findIndex((pt) => pt.date === today);
        if (idx >= 0) history[idx] = point;
        else history.push(point);
      }
      working.stripe = {
        collectedAt: payload.stripe.collectedAt,
        accounts,
        history: history.slice(-180),
        error: payload.stripe.error,
      };
    }
    if (payload.social) working.social = payload.social;
    if (payload.reputation) {
      // Fusão por slug, como o YouTube: histórico preservado, ponto do
      // dia acrescentado, coleta com erro mantém os últimos números.
      working.reputation = working.reputation ?? {};
      for (const [k, v] of Object.entries(payload.reputation)) {
        const snap = normalizeReputation(v);
        if (!snap) continue;
        working.reputation[k] = mergeReputation(working.reputation[k], snap);
      }
    }
    if (payload.youtube) {
      working.youtube = working.youtube ?? {};
      for (const [k, v] of Object.entries(payload.youtube)) {
        if (!v) continue;
        const prev: YoutubeSnapshot | undefined = working.youtube[k];
        const history: YoutubeSnapshot["history"] = [...(prev?.history ?? [])];
        const today = v.collectedAt.slice(0, 10);
        const point = { date: today, subscribers: v.subscribers, totalViews: v.totalViews };
        const idx = history.findIndex((h) => h.date === today);
        if (v.subscribers !== null || v.totalViews !== null) {
          if (idx >= 0) history[idx] = point;
          else history.push(point);
        }
        working.youtube[k] = {
          ...v,
          // Se a coleta de hoje falhou (erro de cota), mantém os
          // últimos vídeos conhecidos em vez de apagar a lista.
          recentVideos: v.recentVideos.length ? v.recentVideos : prev?.recentVideos ?? [],
          subscribers: v.subscribers ?? prev?.subscribers ?? null,
          totalViews: v.totalViews ?? prev?.totalViews ?? null,
          videoCount: v.videoCount ?? prev?.videoCount ?? null,
          history: history.slice(-90),
        };
      }
    }
    const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    await put(ANALYTICS_PATH, JSON.stringify({ ...working, _nonce: nonce }), {
      access: "private",
      contentType: "application/json",
      addRandomSuffix: false,
      allowOverwrite: true,
    });
    let back;
    try {
      back = await readRemote();
    } catch {
      // a escrita foi feita; sem confirmação, devolve o que gravamos
      const written = { ...working, _nonce: nonce } as AnalyticsState;
      memCache = { at: Date.now(), state: written };
      return written;
    }
    memCache = { at: Date.now(), state: back };
    if ((back as AnalyticsState & { _nonce?: string })._nonce === nonce) return back;
    last = back;
  }
  return last;
}

/** Delta entre o valor atual e o ponto do histórico de N dias atrás. */
export function historyDelta(
  snap: YoutubeSnapshot,
  days: number,
  field: "subscribers" | "totalViews",
): number | null {
  const cur = snap[field];
  if (cur === null) return null;
  const cutoff = Date.now() - days * 86_400_000;
  const points = snap.history.filter((h) => h[field] !== null);
  if (points.length === 0) return null;
  // Ponto mais antigo que já passou do corte; sem ele, usa o primeiro.
  const base = [...points].reverse().find((h) => new Date(h.date).getTime() <= cutoff) ?? points[0];
  if (base === points[points.length - 1] && points.length < 2) return null;
  const b = base[field];
  return b === null ? null : cur - b;
}
