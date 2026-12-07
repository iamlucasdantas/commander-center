// Acesso à porta MCP dos agentes (src/app/api/mcp/route.ts).
// - PANEL_API_KEY: acesso completo (todos os agentes de operação).
// - PANEL_READONLY_KEY (opcional, 07/12/2026, onboarding do Marcelo Bielsa,
//   Chief Learning Officer): só as ferramentas de leitura do painel. Toda
//   ferramenta que escreve no painel ou na HighLevel (inclusive hl_request,
//   que aceita qualquer método) é recusada com essa chave.

export type McpAccess = "full" | "readonly" | "unset" | "bad";

/** Read-only tools: they never write to the panel nor to HighLevel. */
export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "panel_status",
  "account_summary",
  "list_contacts",
  "list_conversations",
  "conversation_messages",
  "list_custom_values",
  "list_trigger_links",
  "list_tasks",
  "list_log",
  "list_suggestions",
  "list_requests",
]);

export const READ_ONLY_REFUSAL =
  "Read-only key: this tool writes to the panel or to HighLevel and is not available with this key. Ask the agent who owns the task (or the Chief of Staff) to do it.";

/** Which access the x-panel-key header gives. Empty env values never match. */
export function mcpAccess(header: string | null, fullKey: string | undefined, readOnlyKey: string | undefined): McpAccess {
  if (!fullKey) return "unset";
  if (!header) return "bad";
  if (header === fullKey) return "full";
  if (readOnlyKey && readOnlyKey !== fullKey && header === readOnlyKey) return "readonly";
  return "bad";
}

/** True when this access may call the tool. */
export function toolAllowed(access: McpAccess, tool: string): boolean {
  if (access === "full") return true;
  if (access === "readonly") return READ_ONLY_TOOLS.has(tool);
  return false;
}
