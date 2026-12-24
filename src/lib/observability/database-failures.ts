import { keepAlive } from "@/lib/observability/error-reporter";
import { reportRepeatedError } from "@/lib/observability/repeated-reports";

/**
 * The codes of an ordinary refusal: what our SQL functions raise for a right, a missing row, a rule or a conflict, and
 * what Postgres answers for the same reasons (a constraint, a lock held, two writes that crossed). Checked against every
 * function of `supabase/current/functions` in database-failures.test.ts.
 */
const REFUSAL_CODES = new Set([
  "42501", "P0001", "P0002", "P0711", "23503", "23505", "23514", "40001", "40P01", "55P03", "55006",
  "M0A01", "TKRMS", "PGRST116",
]);

/**
 * Codes our functions raise and Postgres also uses for its own failures (a cached plan after a migration, a missing value,
 * a number out of range): the message tells them apart. Postgres starts its messages in lower case; ours are identifiers
 * or sentences.
 */
const SHARED_CODES = new Set(["22003", "22023", "23502", "0A000", "54000", "55000"]);
const OUR_MESSAGE = /^(?:\p{Lu}|[a-z0-9]+(?:_[a-z0-9]+)+$)/u;

/** Failures whose message only names an object of the schema, never a value: a missing function, table or column. */
const MISSING_OBJECT_CODES = new Set(["42883", "42P01", "42703", "PGRST202", "PGRST204", "PGRST205"]);

/** Whether the database failed (a timeout, a missing function), as opposed to refusing. A code nobody foresaw: failed. */
export function isDatabaseFailure({ code, message }: { code: string; message: string }): boolean {
  if (REFUSAL_CODES.has(code) || /^PT4\d\d$/.test(code)) return false;
  if (SHARED_CODES.has(code)) return !OUR_MESSAGE.test(message);
  // A function may answer through PostgREST with a name of its own (ESTIMATE_DRAFT_BUSY).
  if (/^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(code)) return false;
  // An ended session; any other token PostgREST refuses is a fault of ours.
  if (/^PGRST30\d$/.test(code)) return !/jwt expired/i.test(message);
  return true;
}

/**
 * The `fetch` of the server's Supabase clients. Every failure of the database is reported here, whichever action,
 * route or page meets it: many answer it themselves, with a sentence for the member, and nothing reaches Next. The
 * answer itself is passed on untouched.
 *
 * The report names the call and its SQLSTATE. Never the filters, the message, the details or the hint, which may quote a
 * row; the message only for a missing object.
 */
export const reportingFetch: typeof fetch = async (input, init) => {
  const { pathname } = new URL(input instanceof Request ? input.url : input);
  if (!pathname.startsWith("/rest/v1/")) return fetch(input, init);
  const call = `${init?.method ?? "GET"} ${pathname.slice("/rest/v1/".length)}`;
  // supabase-js tries a read again by itself: the first attempt is the one reported.
  const retried = new Headers(init?.headers).has("X-Retry-Count");
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    if (!retried && !isDeliberateStop(error)) keepAlive(report(call, { cause: causeOf(error) }));
    throw error;
  }
  if (!response.ok && !retried) keepAlive(reportAnswer(call, response.clone()));
  return response;
};

/** The person left (AbortError), or Next stopped a static rendering (its own errors carry a digest). */
export function isDeliberateStop(error: unknown) {
  return typeof error === "object" && error !== null && (("name" in error && error.name === "AbortError") || "digest" in error);
}

/** « ECONNREFUSED », « TimeoutError »: a name, never a sentence. */
function causeOf(error: unknown) {
  const { name, cause } = (error ?? {}) as { name?: unknown; cause?: { code?: unknown } };
  return [cause?.code, name].find((value) => typeof value === "string" && /^\w{1,64}$/.test(value)) ?? null;
}

async function reportAnswer(call: string, response: Response) {
  const body = await response.json().catch(() => null) as { code?: unknown; message?: unknown } | null;
  // A HEAD request has no body: only its status tells, and a 4xx other than « not found » may be a refusal.
  if (!body && response.status < 500 && response.status !== 404) return;
  const code = typeof body?.code === "string" ? body.code : "";
  const message = typeof body?.message === "string" ? body.message : "";
  if (!isDatabaseFailure({ code, message })) return;
  await report(call, {
    sqlstate: /^[A-Z0-9]{5,8}$/.test(code) ? code : null,
    status: response.status,
    ...(MISSING_OBJECT_CODES.has(code) ? { missing: message } : {}),
  });
}

function report(call: string, context: Record<string, unknown>) {
  const failure = new Error(`Database failure: ${call}`);
  failure.name = "DatabaseFailure";
  const key = `${call} ${context.sqlstate ?? context.cause ?? context.status} ${context.missing ?? ""}`;
  return reportRepeatedError(key, { error: failure, source: "database", context: { call, ...context } });
}
