// Rule 27: SMS refused on the Comunidade, except the narrow named list.
// Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { RULE27_SMS_EXCEPTIONS, rule27Block, rule27Exception } from "../src/lib/rule27.ts";

const COM = "comunidade-magnetic-flows";

test("exception list is exactly the 4 named contacts", () => {
  assert.deepEqual(Object.keys(RULE27_SMS_EXCEPTIONS).sort(), ["Lkr5PDjY6KmAgkuVNBeE", "MY2TjxzUb4FiKOk3NEXJ", "QX7QQzgbE5pu7ETAcoGn", "XXX1iNfcmyhprmzEaPEh"]);
});

test("Luiz Lira may get SMS on the Comunidade via send_message", () => {
  assert.equal(rule27Exception(COM, "SMS", "XXX1iNfcmyhprmzEaPEh"), "Luiz Lira");
  assert.equal(rule27Block(COM, "SMS", "XXX1iNfcmyhprmzEaPEh"), null);
  assert.equal(rule27Block(COM, "WhatsApp", "XXX1iNfcmyhprmzEaPEh"), null);
  assert.notEqual(rule27Block(COM, "SMS"), null, "hl_request (no contact) stays blocked");
});

test("Henrique Cunha may get SMS on the Comunidade via send_message", () => {
  assert.equal(rule27Exception(COM, "SMS", "QX7QQzgbE5pu7ETAcoGn"), "Henrique Cunha");
  assert.equal(rule27Block(COM, "sms", "QX7QQzgbE5pu7ETAcoGn"), null);
});

test("earlier exceptions still work", () => {
  assert.equal(rule27Block(COM, "SMS", "MY2TjxzUb4FiKOk3NEXJ"), null);
  assert.equal(rule27Block(COM, "SMS", "Lkr5PDjY6KmAgkuVNBeE"), null);
});

test("any other contact, or no contact (hl_request), is refused", () => {
  assert.match(rule27Block(COM, "SMS", "someOtherContact000"), /Rule 27/);
  assert.match(rule27Block(COM, "SMS"), /Rule 27/);
  assert.match(rule27Block(COM, "SMS", "constructor"), /Rule 27/);
  assert.equal(rule27Exception(COM, "SMS", "toString"), null);
});

test("WhatsApp is never blocked; other accounts are untouched", () => {
  assert.equal(rule27Block(COM, "WhatsApp", "someOtherContact000"), null);
  assert.equal(rule27Block("food-truck-qc", "SMS", "someOtherContact000"), null);
  assert.equal(rule27Exception("food-truck-qc", "SMS", "QX7QQzgbE5pu7ETAcoGn"), null);
});
