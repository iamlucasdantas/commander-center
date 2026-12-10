// Regra 27 (Lucas, 2026-12-04): toda mensagem a membro da Comunidade sai
// SOMENTE pelo WhatsApp nativo da HighLevel na subconta da Comunidade.
// type "SMS" lá vira torpedo (aconteceu com o Kauan em 04/12 06:32), então
// é recusado no send_message e no hl_request POST /conversations/messages.
export const RULE27_SLUGS = new Set(["comunidade-magnetic-flows"]);

// Exceção estreita: SMS (canal direto do Lucas, WhatsApp via Wazzy/QR)
// liberado SÓ no send_message e SÓ para estes contatos da Comunidade, que
// não são membros nem clientes. Qualquer outro contato, e o hl_request,
// seguem presos à regra. Mudar esta lista exige PR e confirmação escrita
// do Lucas.
//   - Rodrigo Mendes e Henrique Diniz: pedido do Lucas ao Ted em 04/12 (PR #21).
//   - Henrique Cunha: pedido do Lucas ao Tite em 06/12, lembrete do suporte
//     ("Pode mandar pro Henrique Cunha"); conversa WOFtiF6irRxznCT2xYPb.
//   - Luiz Lira: parceiro do pós-jogo; Lucas liberou o Roberto Carlos em 09/12
//     ("se eu liberar ele para o Lira, ele tem que liberar"); conversa oHuDi4LLV7oYoaFvp6V6.
export const RULE27_SMS_EXCEPTIONS: Readonly<Record<string, string>> = {
  MY2TjxzUb4FiKOk3NEXJ: "Rodrigo Mendes",
  Lkr5PDjY6KmAgkuVNBeE: "Henrique Diniz",
  QX7QQzgbE5pu7ETAcoGn: "Henrique Cunha",
  XXX1iNfcmyhprmzEaPEh: "Luiz Lira",
};

export const RULE27_MESSAGE =
  "Rule 27: on comunidade-magnetic-flows messages go out only on the native WhatsApp channel. Use type WhatsApp, never SMS. If WhatsApp is not possible, do not send: open a P1 task.";

/** Name of the excepted contact when this SMS is allowed by the narrow exception, else null. */
export function rule27Exception(slug: string, type: string, contactId: string): string | null {
  if (!RULE27_SLUGS.has(slug) || type.trim().toUpperCase() !== "SMS") return null;
  return Object.prototype.hasOwnProperty.call(RULE27_SMS_EXCEPTIONS, contactId) ? RULE27_SMS_EXCEPTIONS[contactId] : null;
}

/** Refusal text when the send breaks rule 27, else null. No contactId (hl_request) = no exception. */
export function rule27Block(slug: string, type: string, contactId = ""): string | null {
  if (!RULE27_SLUGS.has(slug)) return null;
  if (type.trim().toUpperCase() !== "SMS") return null;
  if (contactId && rule27Exception(slug, type, contactId)) return null;
  return RULE27_MESSAGE;
}
