// Credential-shaped values: provider API keys (sk-…) and bearer credentials.
// Shared by the error reporter and the API key adapter, which also masks the
// exact key it holds. Used on text that leaves a process boundary: a log, a
// delivered error, a stored lab run, a response.

export const REDACTED = "[clé masquée]";
const SECRET_PATTERNS = [
  /\b(?:sk|sk-ant)-[A-Za-z0-9_-]{16,}/g,
  /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
];

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((value, pattern) => value.replace(pattern, (_match, scheme?: string) =>
    typeof scheme === "string" ? `${scheme} ${REDACTED}` : REDACTED), text);
}

/**
 * Addresses without what they say of a person: no search terms, and no token of the customer portal, which opens a quote.
 * A stack may quote the page's own address (an inline script), a message the one it could not read.
 */
export function redactAddresses(text: string): string {
  return text
    .replace(/((?:https?:\/\/|\/)[^\s?#"'`()<>]*)[?#][^\s"'`()<>]*/g, "$1")
    // A source file under a `portal` folder keeps its name.
    .replace(/(\/portal\/)([^\s/"'`()<>]+)/g, (whole, folder: string, segment: string) =>
      /\.[cm]?[jt]sx?(?::\d+)*$/.test(segment) ? whole : `${folder}[token]`);
}

/** What may leave in a report: neither a credential nor what an address says of a person. */
export const redactText = (text: string) => redactAddresses(redactSecrets(text));

export function redactValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return redactText(value);
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactValue(entry, depth + 1)]));
}

/** Whether a short provider field (a model id, a request id) carries a credential-shaped value. */
export function containsCredential(text: string): boolean {
  return redactSecrets(text) !== text;
}
