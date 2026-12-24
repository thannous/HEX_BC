import type { ReportedErrorEvent } from "@/lib/observability/collector";
import { safeErrorName } from "@/lib/observability/error-details";
import { KNOWN_FAILURES, MESSAGE_WITHHELD } from "@/lib/observability/known-failures";
import { redactAddresses } from "@/lib/observability/redaction";

/** What Node, its network client, Next and Supabase's storage say in words of their own; codes are in `cause`. */
const KNOWN_FAILURE = new RegExp([
  ...KNOWN_FAILURES,
  "^fetch failed$",
  "^This operation was aborted$",
  "^The operation was aborted due to timeout$",
  "^(?:socket hang up|other side closed|terminated|aborted)$",
  "^(?:getaddrinfo|connect|read|write) E[A-Z_]{3,20}",
  // « ENOENT: no such file or directory, open '/…' »
  "^E[A-Z0-9]{3,20}: [a-z -]{3,60}(?:, [a-z]{2,20})?",
  "Failed to find Server Action",
  "^Body exceeded",
  "^(?:Object|Bucket) not found$",
  "^The resource already exists$",
  "^The object exceeded the maximum allowed size$",
  "^(?:Bad Gateway|Gateway Timeout|Service Unavailable|Internal Server Error)$",
].join("|"));

/** What database-failures.ts writes: a table or a function, never a value. */
const DATABASE_FAILURE = /^Database failure: [A-Z]{3,7} (?:rpc\/)?[a-z0-9_]*$/;

/** A failure of ours named in capitals: « ESTIMATE_V3_ENGINE_INVARIANT_BROKEN: … ». What follows the name is left out. */
const NAMED_FAILURE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+(?=:|$)/;

const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** Everything a context may say, and the form each has. A field that is not here does not compile, and is not sent. */
const CONTEXT = {
  // The page or route, as its folder is named: never the address.
  method: /^[A-Z]{3,7}$/,
  routerKind: /^(?:App|Pages) Router$/,
  routePath: /^\/[\w./[\]()@-]*$/,
  routeType: /^[a-z]{1,20}$/,
  where: /^Unexpected [a-z ]{1,40} error$/i,
  // A call of the database: « POST rpc/confirm_brief », its SQLSTATE and the object of the schema that is missing.
  call: /^[A-Z]{3,7} [\w/]*$/,
  sqlstate: /^[A-Z0-9]{5,8}$/,
  missing: /^(?:function|relation|column|operator|Could not find) [^\n]{1,300}$/,
  cause: /^[\w >]{1,200}$/,
  status: /^(?:\d{3}|[a-z_]{1,40})$/,
  error_code: /^[A-Z][A-Z0-9_]{2,80}$/,
  held_back: /^\d{1,9}$/,
  tenant_id: UUID,
  job_id: UUID,
  set_id: UUID,
  version_id: UUID,
  correlation_id: UUID,
} satisfies Record<string, RegExp>;

export type ReportContext = { [Field in keyof typeof CONTEXT]?: string | number | null };

function deliveredContext(context: Record<string, unknown> = {}, error: unknown): Record<string, unknown> | undefined {
  const kept = Object.entries(context).flatMap(([field, value]) => {
    if (!Object.hasOwn(CONTEXT, field) || value === undefined) return [];
    return [[field, value === null || CONTEXT[field as keyof typeof CONTEXT].test(String(value)) ? value : "withheld"]];
  });
  // The answer of a service (storage, a model provider) that refused.
  const { status } = (error ?? {}) as { status?: unknown };
  if (Number.isInteger(status) && Number(status) >= 100 && Number(status) <= 599) kept.push(["error_status", Number(status)]);
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

/** A frame, when it names a place in code; the folders above the application and its packages are left out. */
function deliveredFrame(line: string): string | null {
  const frame = /^\s*at (async )?(?:((?:new )?[\w$.<>#]+(?: \[as [\w$.]+\])?) )?\(?((?:file:\/\/)?(?:\/|[A-Za-z]:\\)[^\n]*?\.[cm]?[jt]sx?(?::\d+){2}|node:[\w/.]+(?::\d+){0,2}|<anonymous>)\)?$/.exec(line);
  if (!frame) return null;
  const { process: runtime } = globalThis as { process?: { cwd?: () => string } };
  const place = redactAddresses(frame[3]).replace("file://", "").replace(`${runtime?.cwd?.() ?? ""}/`, "")
    .replace(/^.*\/(?=node_modules\/)/, "");
  return `    at ${frame[1] ?? ""}${frame[2] ? `${frame[2]} (${place})` : place}`;
}

/** A Zod error's message is its issues as JSON, with the names of what was read: only their kinds are told. */
function validationKinds(error: unknown): string | null {
  const { name, issues } = (error ?? {}) as { name?: unknown; issues?: unknown };
  if (name !== "ZodError" && name !== "$ZodError" || !Array.isArray(issues)) return null;
  const kinds = issues.map((issue: { code?: unknown } | null) => issue?.code).filter((code) => typeof code === "string" && /^[a-z_]{1,40}$/.test(code));
  return `Validation failed (${[...new Set(kinds)].slice(0, 5).join(", ")})`;
}

/**
 * The event a collector receives. A message may hold a client's name, an amount or a file: it stays whole in the server's
 * log, and only fixed words leave. The name, the codes, the frames and the fields listed above lead to the cause.
 * `fixedMessage` is one the reporter wrote itself.
 */
export function deliveredEvent(event: ReportedErrorEvent, error: unknown, frames: string[], fixedMessage: string | null): ReportedErrorEvent {
  const { message: said } = (typeof error === "string" ? { message: error } : error ?? {}) as { message?: unknown };
  const text = typeof said === "string" ? said : "";
  const message = fixedMessage ?? DATABASE_FAILURE.exec(text)?.[0] ?? NAMED_FAILURE.exec(text)?.[0]
    ?? validationKinds(error) ?? KNOWN_FAILURE.exec(text)?.[0] ?? MESSAGE_WITHHELD;
  const name = safeErrorName(event.name) ?? "Error";
  const stack = frames.map(deliveredFrame).filter((frame) => frame !== null);
  // Next's reference: a number, or the name of one of its own signals, which an address may follow.
  const digest = /^(?:\d{1,20}|[A-Z][A-Z_]{2,60})(?=;|$)/.exec(event.digest ?? "")?.[0];
  const context = deliveredContext(event.context, error);
  return {
    source: event.source,
    name,
    message,
    ...(stack.length > 0 ? { stack: [`${name}: ${message}`, ...stack].join("\n") } : {}),
    ...(digest ? { digest } : {}),
    ...(event.cause ? { cause: event.cause } : {}),
    ...(context ? { context } : {}),
    timestamp: event.timestamp,
  };
}
