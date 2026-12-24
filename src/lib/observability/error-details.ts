import { redactSecrets, redactValue } from "@/lib/observability/redaction";

/** An error, then what caused it: `cause`, or `originalError` as storage-js names it. */
export function errorChain(error: unknown): unknown[] {
  const chain: unknown[] = [];
  let next = error;
  while (next !== undefined && next !== null && !chain.includes(next) && chain.length < 5) {
    chain.push(next);
    const { cause, originalError } = next as { cause?: unknown; originalError?: unknown };
    next = cause ?? originalError;
  }
  return chain;
}

/** ENOTFOUND, 57014, rate_limit_exceeded: the form of a code. A word alone may be anything. */
const safeCode = (value: unknown) =>
  typeof value === "string" && /^(?:[A-Z][A-Z0-9_]{2,63}|[0-9A-Z]{5}|[a-z]+(?:_[a-z]+){1,6})$/.test(value) ? value : null;

/** The name of a class of errors, which ends as such; another one could be a person's. */
export const safeErrorName = (value: unknown) =>
  typeof value === "string" && /^[A-Za-z]\w{0,56}(?:Error|Exception|Failure|Refusal|Aborted)$|^Error$/.test(value) ? value : null;

/** « TypeError > ENOTFOUND »: a code, or else a name, never a sentence. The error's own name is already in the event. */
export function safeCause(error: unknown): string | undefined {
  const labels = errorChain(error).map((link, depth) => {
    const { code, name } = link as { code?: unknown; name?: unknown };
    return safeCode(code) ?? (depth > 0 ? safeErrorName(name) : null);
  }).filter((label) => label !== null);
  return labels.length > 0 ? labels.join(" > ") : undefined;
}

/**
 * Everything an error says, for the server's own log: its fields (host, status, code) and those of its causes. Keys and
 * credentials are masked there too; an object it carries, such as a request and its headers, is left out, except the
 * `details` our own errors are given.
 */
export function detailsForLog(error: unknown): unknown[] {
  return errorChain(error).map((link) => {
    if (typeof link !== "object" || link === null) return redactValue(link);
    const { name, message, stack } = link as { name?: unknown; message?: unknown; stack?: unknown };
    return Object.fromEntries(Object.entries({ ...link, name, message, stack })
      .filter(([key, value]) => value !== undefined && (key === "details" || value === null || typeof value !== "object"))
      .map(([key, value]) => [key, typeof value === "string" ? redactSecrets(value) : redactValue(value)]));
  });
}
