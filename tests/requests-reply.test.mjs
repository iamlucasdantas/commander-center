// Unit test for the text sent to the customer when a SaaS request is "feito".
// Run: npm test  (Node 22.18+ / 24 strips the TypeScript types natively.)
import { test } from "node:test";
import assert from "node:assert/strict";
import { DONE_FOLLOW_UP, doneReply } from "../src/lib/requests-types.ts";

test("follow-up question is the exact sentence ordered by Lucas", () => {
  assert.equal(DONE_FOLLOW_UP, "Pode testar e me dizer se ficou certo?");
});

test("done reply = result + one space + the question", () => {
  assert.equal(
    doneReply("Pronto! Liberei o acesso de ana@exemplo.com à subconta Loja X."),
    "Pronto! Liberei o acesso de ana@exemplo.com à subconta Loja X. Pode testar e me dizer se ficou certo?",
  );
});

test("trailing whitespace in the result does not double the space", () => {
  assert.equal(doneReply("Link criado.  \n"), "Link criado. Pode testar e me dizer se ficou certo?");
});

test("question is never added twice (re-run or manual close)", () => {
  const once = doneReply("Conta pausada.");
  assert.equal(doneReply(once), once);
  assert.equal(once.split(DONE_FOLLOW_UP).length - 1, 1);
});
