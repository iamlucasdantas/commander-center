// Decides whether a HighLevel custom value looks like a credential, so the
// agent MCP never returns it in clear text and never lets an agent edit it.
// Checks the NAME and the VALUE: a token saved under a short name such as
// "PIT" (06/12/2026 incident, Comunidade Magnetic Flows) slipped through the
// old name-only check.

const SECRET_NAME =
  /(key|token|secret|private|integration|password|senha|credential|bearer|\bpit\b|\bapi\b|\bjwt\b)/i;

const SECRET_VALUE = [
  /^\s*pit-[0-9a-f-]{20,}/i, // HighLevel Private Integration Token
  /^\s*(sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/, // OpenAI / Stripe style keys
  /^\s*eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./, // JWT
  /^\s*(ghp|gho|ghs|github_pat)_[A-Za-z0-9_]{20,}/, // GitHub tokens
  /^\s*xox[abposr]-[A-Za-z0-9-]{10,}/, // Slack tokens
  /^\s*EAA[A-Za-z0-9]{30,}/, // Meta access tokens
  /^\s*AIza[0-9A-Za-z_-]{30,}/, // Google API keys
  /^\s*Bearer\s+\S{16,}/i,
];

export function looksSecretName(name: unknown): boolean {
  return typeof name === "string" && SECRET_NAME.test(name);
}

export function looksSecretValue(value: unknown): boolean {
  return typeof value === "string" && SECRET_VALUE.some((re) => re.test(value));
}

export function isSecretCustomValue(name: unknown, value: unknown): boolean {
  return looksSecretName(name) || looksSecretValue(value);
}
