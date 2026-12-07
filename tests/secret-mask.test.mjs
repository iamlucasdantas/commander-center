// Unit test for the credential mask of list_custom_values / update_custom_value.
// Run: npm test. All token-like strings below are FAKE examples.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isSecretCustomValue, looksSecretName, looksSecretValue } from "../src/lib/secret-mask.ts";

const FAKE_PIT = "pit-00000000-1111-2222-3333-444444444444";

test("short name PIT is treated as a credential (06/12 incident)", () => {
  assert.equal(looksSecretName("PIT"), true);
  assert.equal(isSecretCustomValue("PIT", "anything"), true);
});

test("a PIT value is hidden even under an innocent name", () => {
  assert.equal(looksSecretValue(FAKE_PIT), true);
  assert.equal(isSecretCustomValue("Config", FAKE_PIT), true);
});

test("old name rules still apply", () => {
  for (const n of ["Open AI API Key", "Meta Access Token", "Private Integration N8N", "Senha do painel"]) {
    assert.equal(looksSecretName(n), true, n);
  }
});

test("other token shapes are caught by value", () => {
  for (const v of [
    "sk-proj-AAAAAAAAAAAAAAAAAAAAAAAA",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc",
    "ghp_AAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "EAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    "Bearer abcdefghijklmnopqrstuvwxyz",
  ]) {
    assert.equal(looksSecretValue(v), true, v);
  }
});

test("ordinary custom values stay visible", () => {
  const visible = [
    ["Instagram", "https://www.instagram.com/example"],
    ["Pipeline", "Vendas"],
    ["Spitfire", "texto"],
    ["Meta Pixel", "2436547313201447"],
    ["Chave PIX", "PIX: exemplo@exemplo.com"],
    ["Número de Vagas", "5"],
    ["Link Partner", "https://partner.example.com"],
  ];
  for (const [n, v] of visible) {
    assert.equal(isSecretCustomValue(n, v), false, `${n}=${v}`);
  }
});
