// MCP access: full key vs read-only key (PANEL_READONLY_KEY).
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mcpAccess, READ_ONLY_TOOLS, toolAllowed } from "../src/lib/mcp-access.ts";

const FULL = "full-key-example-0000";
const RO = "readonly-key-example-1111";

test("keys map to the right access", () => {
  assert.equal(mcpAccess(FULL, FULL, RO), "full");
  assert.equal(mcpAccess(RO, FULL, RO), "readonly");
  assert.equal(mcpAccess("wrong", FULL, RO), "bad");
  assert.equal(mcpAccess(null, FULL, RO), "bad");
  assert.equal(mcpAccess(FULL, undefined, RO), "unset");
});

test("no read-only env, or an empty one, never opens a door", () => {
  assert.equal(mcpAccess("", FULL, ""), "bad");
  assert.equal(mcpAccess("anything", FULL, undefined), "bad");
  assert.equal(mcpAccess(FULL, FULL, FULL), "full");
});

test("read-only key: reading tools allowed, every writing tool refused", () => {
  for (const t of ["panel_status", "account_summary", "list_tasks", "list_log", "list_requests"]) assert.equal(toolAllowed("readonly", t), true, t);
  for (const t of ["create_task", "update_task", "add_log", "send_message", "hl_request", "upload_media", "update_custom_value", "register_suggestion", "update_request", "ingest_metrics", "ingest_reputation"]) assert.equal(toolAllowed("readonly", t), false, t);
});

test("full key keeps every tool; bad and unset get none", () => {
  assert.equal(toolAllowed("full", "create_task"), true);
  assert.equal(toolAllowed("bad", "list_tasks"), false);
  assert.equal(toolAllowed("unset", "list_tasks"), false);
});

test("every tool of the server is classified, and read-only names exist", () => {
  const src = readFileSync(new URL("../src/app/api/mcp/route.ts", import.meta.url), "utf8");
  const names = [...src.matchAll(/^    name: "([a-z_]+)",$/gm)].map((m) => m[1]);
  assert.ok(names.length >= 20, `found ${names.length} tools`);
  for (const r of READ_ONLY_TOOLS) assert.ok(names.includes(r), `read-only tool ${r} not in TOOLS`);
  const writes = names.filter((n) => !READ_ONLY_TOOLS.has(n));
  // A new tool lands here by default (refused for read-only) until someone adds it on purpose.
  assert.deepEqual(writes.sort(), ["add_log", "create_task", "hl_request", "ingest_metrics", "ingest_reputation", "register_suggestion", "send_message", "update_custom_value", "update_request", "update_task", "upload_media"]);
});
