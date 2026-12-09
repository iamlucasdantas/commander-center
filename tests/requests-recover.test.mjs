// C-01: pedido que chega sem tipo vira "pendente" com os campos relidos do contato.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  contactPedidoFields, flatBody, incompleteMotivo, inferTipo, isMissingTipo, mergeFromContact, missingFor,
} from "../src/lib/requests-recover.ts";

// Formato do GET /contacts/{id} da HighLevel (só o que importa).
const contact = {
  contact: {
    id: "3GtHrc7liOkZcvOu88e5",
    customFields: [
      { id: "YzwoeJvWONAKd005vaFt", value: "acesso" }, // pedido_tipo velho (o painel grava a cada resposta)
      { id: "uMqtDXBQOmBrqbSdheIr", value: "Grupo Silva" },
      { id: "ceVEOFA76StTCsPtpe5g", value: "QR Code Grupo Silva" },
      { id: "O1aAp6YNN5kzaJnSkrEh", value: "https://stevo.chat/instancias/x" },
      { id: "JGZaEJUxEaolRAs7NNIE", value: "resposta antiga" }, // pedido_resposta: ignorado
    ],
  },
};

test("only the missing-tipo error is recovered", () => {
  assert.equal(isMissingTipo("tipo must be acesso, pausar, link or stevo"), true);
  assert.equal(isMissingTipo("contact_id is required"), false);
  assert.equal(isMissingTipo("solicitante_email is required"), false);
});

test("contact fields are read by id, pedido_resposta is ignored", () => {
  assert.deepEqual(contactPedidoFields(contact), {
    pedido_tipo: "acesso",
    pedido_subconta: "Grupo Silva",
    pedido_link_nome: "QR Code Grupo Silva",
    pedido_link_url: "https://stevo.chat/instancias/x",
  });
  assert.deepEqual(contactPedidoFields(null), {});
  assert.deepEqual(contactPedidoFields({ contact: {} }), {});
});

test("flatBody merges customData and drops the key (no second merge in parseIncoming)", () => {
  const f = flatBody({ contact_id: "c1", customData: { pedido_link_url: "", email: "a@b.com" } });
  assert.equal(f.customData, undefined);
  assert.equal(f.email, "a@b.com");
  assert.equal(f.contact_id, "c1");
});

test("body wins; contact only fills blanks; stale pedido_tipo never comes in", () => {
  const body = { contact_id: "c1", email: "f@x.com", pedido_link_url: "https://novo.example", pedido_subconta: "" };
  const m = mergeFromContact(body, contactPedidoFields(contact));
  assert.equal(m.pedido_link_url, "https://novo.example");
  assert.equal(m.pedido_subconta, "Grupo Silva");
  assert.equal(m.pedido_link_nome, "QR Code Grupo Silva");
  assert.equal(m.pedido_tipo, undefined);
  assert.equal(m.tipo, undefined);
});

test("tipo is inferred only when unambiguous, never pausar", () => {
  assert.equal(inferTipo({ pedido_link_url: "https://a" }), "link");
  assert.equal(inferTipo({ email_usuario: "a@b.com" }), "acesso");
  assert.equal(inferTipo({ pedido_link_url: "https://a", pedido_email_usuario: "a@b.com" }), null);
  assert.equal(inferTipo({ pedido_subconta: "X" }), null);
  assert.equal(inferTipo({}), null);
});

test("missing fields per tipo", () => {
  assert.deepEqual(missingFor("link", { pedido_link_url: "https://a" }), ["subconta", "link_nome"]);
  assert.deepEqual(missingFor("acesso", { email_usuario: "a@b.com", subconta: "X" }), []);
});

test("motivo says it was NOT executed and how to run it", () => {
  const m = incompleteMotivo("link", ["subconta"]);
  assert.match(m, /Não foi executado/);
  assert.match(m, /update_request status novo/);
  assert.match(m, /Ainda falta: subconta\./);
  assert.ok(!incompleteMotivo("link", []).includes("Ainda falta"));
});
