// Credential-shaped values: provider API keys (sk-…), bearer credentials, session and signed-link tokens (JWT) and the
// database's service key.
// Shared by the error reporter and the API key adapter, which also masks the
// exact key it holds. Used on text that leaves a process boundary: a log, a
// delivered error, a stored lab run, a response.

export const REDACTED = "[clé masquée]";
const SECRET_PATTERNS = [
  /\b(?:sk|sk-ant)-[A-Za-z0-9_-]{16,}/g,
  /\b(Bearer)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  // The header is bounded: a long text of « eyJ » without a dot would be read again from each of them.
  /eyJ[\w-]{1,1000}(?:\.[\w-]*){2,4}/g,
  /sb_secret_[\w-]+/g,
];

export function redactSecrets(text: string): string {
  return SECRET_PATTERNS.reduce((value, pattern) => value.replace(pattern, (_match, scheme?: string) =>
    typeof scheme === "string" ? `${scheme} ${REDACTED}` : REDACTED), text);
}

/**
 * Addresses without what they say of a person: no search terms, and no token of the customer portal, which opens a quote.
 * A stack may quote the page's own address (an inline script), a message the one it could not read.
 * An address may hold a parenthesis or an apostrophe, so it goes on to a space, a double quote or an angle bracket: a
 * word that has a slash loses all that follows its first « ? » or « # », but for the position a frame ends with.
 */
export function redactAddresses(text: string): string {
  return text
    .replace(/[^\s"<>]+/g, (word) => word.replace(/^([^/]*\/[^?#]*)[?#](.*)$/, (_word, address: string, rest: string) =>
      address + (/(?::\d+:\d+)?[)'`\],.;]{0,3}$/.exec(rest)?.[0] ?? "")))
    // A source file under a `portal` folder keeps its name.
    .replace(/(\/portal\/)([^\s/"'`()<>]+)/g, (whole, folder: string, segment: string) =>
      /\.[cm]?[jt]sx?(?::\d+)*$/.test(segment) ? whole : `${folder}[token]`);
}

/**
 * What may leave in a report: neither a credential nor what an address says of a person. Addresses first: the words
 * that replace a credential hold a space, where the rest of its address would be taken for another word.
 */
export const redactText = (text: string) => redactSecrets(redactAddresses(text));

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
