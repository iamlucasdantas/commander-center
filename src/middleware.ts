import { NextResponse, type NextRequest } from "next/server";

// PROTEÇÃO DO PAINEL (aprovada pelo Lucas em 2026-12-03). O domínio
// público commander-center-seven.vercel.app fica fora do SSO do Vercel
// e mostrava o painel inteiro sem login, com rotas internas de escrita
// abertas (inclusive exclusão de contatos na HighLevel). Neste domínio:
//   - páginas -> 307 para o mesmo caminho no endereço com SSO do Vercel
//     (o Vercel pede o login lá);
//   - APIs com chave própria, usadas por agentes, workflow, coletor e
//     OAuth -> seguem abertas (cada rota confere a própria chave);
//   - todas as outras /api/* -> 401.
// Nos endereços com SSO nada muda: o Vercel só deixa entrar quem fez login.
// Desfazer: Instant Rollback na Vercel ou reverter o PR.

export const SSO_ORIGIN = "https://commander-center-lucasdantasprojects.vercel.app";

const PUBLIC_HOSTS = new Set(
  ["commander-center-seven.vercel.app", ...(process.env.PANEL_PUBLIC_HOSTS ?? "").split(",")]
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean),
);

export type Decision = { kind: "next" } | { kind: "redirect"; to: string } | { kind: "deny" };

/** Rotas de API com chave própria, liberadas no domínio público. */
function keyedApi(path: string, method: string): boolean {
  if (path === "/api/openbot" || path.startsWith("/api/openbot/")) return true; // ponte, sugestões, OAuth
  if (path === "/api/mcp" || path.startsWith("/api/mcp/")) return true; // MCP dos agentes
  if (path === "/api/collector/ingest") return true; // coletor
  if (path === "/api/requests") return method === "POST" || method === "OPTIONS"; // workflow da HighLevel
  return false;
}

export function decide(host: string, path: string, method: string, search = ""): Decision {
  if (!PUBLIC_HOSTS.has(host.toLowerCase())) return { kind: "next" };
  if (path === "/api" || path.startsWith("/api/")) {
    return keyedApi(path, method.toUpperCase()) ? { kind: "next" } : { kind: "deny" };
  }
  return { kind: "redirect", to: `${SSO_ORIGIN}${path}${search}` };
}

export function middleware(req: NextRequest) {
  const host = (req.headers.get("host") ?? req.nextUrl.host ?? "").split(":")[0];
  const d = decide(host, req.nextUrl.pathname, req.method, req.nextUrl.search);
  if (d.kind === "next") return NextResponse.next();
  if (d.kind === "redirect") return NextResponse.redirect(d.to, 307);
  return NextResponse.json(
    { ok: false, error: `Panel login required: use ${SSO_ORIGIN}` },
    { status: 401 },
  );
}

export const config = {
  // tudo menos arquivos estáticos do Next e ícones
  matcher: ["/((?!_next/static|_next/image|favicon.ico|icon|apple-icon|robots.txt).*)"],
};
