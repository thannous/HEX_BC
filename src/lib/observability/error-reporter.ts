import {
  collectorRequest,
  ERROR_REPORTER_LOG_PREFIX,
  publicErrorReportingDsn,
  type ReportedErrorEvent,
} from "@/lib/observability/collector";
import { deliveredEvent, type ReportContext } from "@/lib/observability/delivered-event";
import { safeCause } from "@/lib/observability/error-details";
import { redactText, redactValue } from "@/lib/observability/redaction";

export { ERROR_REPORTER_LOG_PREFIX };

const ERROR_REPORT_TIMEOUT_MS = 2_000;

export type ReportErrorInput = {
  error: unknown;
  source: string;
  context?: ReportContext;
};

/** Read when the server runs. The public one also counts here, so that the server reports whenever the browser does. */
export function getErrorReportingDsn(): string | null {
  return process.env.ERROR_REPORTING_DSN?.trim() || process.env.SENTRY_DSN?.trim() || publicErrorReportingDsn() || null;
}

/** A PostgREST error, as supabase-js gives it to the caller. */
export function isDatabaseError(error: unknown): error is { code: unknown; message?: unknown } {
  return typeof error === "object" && error !== null && "code" in error && "details" in error && "hint" in error;
}

/**
 * A database error thrown as it came: its message may quote a row (« invalid input syntax … "value" »). Only the name of
 * a rule of ours, or its code, is repeated; the rest stays in the server's own log.
 */
function databaseErrorMessage(error: unknown): string | null {
  if (!isDatabaseError(error)) return null;
  const { code, message } = error;
  if (typeof message === "string" && /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/.test(message)) return message;
  return `Database error (${typeof code === "string" && /^[A-Z0-9]{5,8}$/.test(code) ? code : "no code"})`;
}

/** The message of a failed JSON.parse quotes what it read: the body of a request. */
function isJsonSyntaxError(error: unknown): boolean {
  return error instanceof Error && error.name === "SyntaxError" && /JSON/.test(`${error.message} ${error.stack ?? ""}`);
}

/** The frames of a stack, without the message it starts with (which may itself hold several lines). */
function framesOf({ message, stack }: Error): string[] {
  if (!stack) return [];
  const start = message ? stack.indexOf(message) : -1;
  return stack.slice(start < 0 ? 0 : start + message.length).split("\n").filter((line) => /^\s*at |^\S*@/.test(line));
}

/** A page that throws a database error as it came reaches us as an Error whose message is that object, in JSON (Next). */
function thrownObject(error: unknown): unknown {
  if (!(error instanceof Error) || !/^\{"/.test(error.message)) return null;
  try { return JSON.parse(error.message); } catch { return null; }
}

/** The message of an error that may quote a row or a request, rewritten here; null for any other. */
const rewrittenMessage = (error: unknown) => databaseErrorMessage(error) ?? databaseErrorMessage(thrownObject(error)) ?? (isJsonSyntaxError(error) ? "Invalid JSON" : null);

export function normalizeReportedError(error: unknown): {
  name: string;
  message: string;
  stack?: string;
  digest?: string;
} {
  const safeMessage = rewrittenMessage(error);
  if (error instanceof Error) {
    const stack = safeMessage === null ? error.stack : framesOf(error).join("\n");
    const digest =
      "digest" in error && typeof error.digest === "string"
        ? error.digest
        : undefined;
    return {
      // A name is a class name; anything else (a provider could set one) is not repeated.
      name: /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : "Error",
      message: redactText(safeMessage ?? error.message),
      stack: stack === undefined ? undefined : redactText(stack),
      digest: digest === undefined ? undefined : redactText(digest),
    };
  }

  return {
    name: "Error",
    message: redactText(safeMessage ?? String(error)),
  };
}

/**
 * What a log line may show of an error: its name, a short code and digest, and its message and stack redacted.
 * Never the raw object, whose own properties (a request, its headers) the console would print.
 */
function sanitizedForLog(error: unknown) {
  const normalized = normalizeReportedError(error);
  const code = typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string"
    && /^[A-Z0-9_]{1,64}$/.test((error as { code: string }).code) ? (error as { code: string }).code : undefined;
  return { ...normalized, ...(code ? { code } : {}) };
}

/**
 * A provider error, a stack or a context may quote a key, an Authorization header (personal API keys, « Accès IA ») or
 * the address of a page. This is the event the server's log may hold; what a collector receives says less
 * (delivered-event.ts).
 */
function buildEvent(input: ReportErrorInput): ReportedErrorEvent {
  const cause = safeCause(input.error);
  return {
    source: input.source,
    ...normalizeReportedError(input.error),
    ...(cause ? { cause } : {}),
    context: input.context === undefined ? undefined : redactValue(input.context) as Record<string, unknown>,
    timestamp: new Date().toISOString(),
  };
}

async function deliverErrorEvent(dsn: string, event: ReportedErrorEvent) {
  const { url, body, sentryAuth } = collectorRequest(dsn, event);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (sentryAuth) {
    headers["X-Sentry-Auth"] = `Sentry ${Object.entries(sentryAuth).map(([name, value]) => `${name}=${value}`).join(", ")}`;
  }
  let response: Response | undefined;
  try {
    response = await fetch(url, {
      method: "POST", headers, body, referrerPolicy: "no-referrer", signal: AbortSignal.timeout(ERROR_REPORT_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`${sentryAuth ? "Sentry store" : "Error reporting endpoint"} rejected the event (${response.status}).`);
    }
  } finally {
    // The collector response is unused. Releasing its body also closes an
    // endless stream; the same deadline remains active through cancellation.
    await response?.body?.cancel();
  }
}

export async function reportErrorAndWait(input: ReportErrorInput): Promise<void> {
  const event = buildEvent(input);
  const dsn = getErrorReportingDsn();
  if (!dsn) {
    console.error(ERROR_REPORTER_LOG_PREFIX, event);
    return;
  }

  try {
    const delivered = deliveredEvent(event, input.error, input.error instanceof Error ? framesOf(input.error) : [], rewrittenMessage(input.error));
    // The message is only whole here. The time is the same in both.
    if (delivered.message !== event.message) console.error(ERROR_REPORTER_LOG_PREFIX, "message withheld from the report", event);
    await deliverErrorEvent(dsn, delivered);
  } catch (deliveryError) {
    console.error(ERROR_REPORTER_LOG_PREFIX, "delivery failed", deliveryError, event);
  }
}

/** Lets a report finish after the answer: a hosted function may otherwise stop as soon as it has answered. */
export function keepAlive(task: Promise<unknown>): void {
  // What `after` relies on (next/server); this module also runs outside Next (the local workers).
  const platform = (globalThis as { [key: symbol]: { get?: () => { waitUntil?: (task: Promise<unknown>) => void } | undefined } | undefined })[
    Symbol.for("@next/request-context")];
  platform?.get?.()?.waitUntil?.(task);
}

export function reportError(input: ReportErrorInput): void {
  keepAlive(reportErrorAndWait(input));
}

const UNCAUGHT_EXCEPTION_REPORT_TIMEOUT_MS = 2_000;

type ProcessErrorTarget = Pick<NodeJS.Process, "on">;

const installedTargets = new WeakSet<object>();

/**
 * Next 16 hands the body of a proxied non-GET request to its route through
 * `replaceRequestBody` (next/dist/server/body-streams.js). It copies a plain
 * Readable's listeners and destroy methods onto the IncomingMessage, which
 * drops the router's `error` listener and Node's guard that emits an aborted
 * request's error only when someone listens. When the client leaves before the
 * route answers (a navigation while a POST or PATCH is pending), Node's HTTP
 * server destroys the request with its ConnResetException("aborted") and the
 * error reaches `uncaughtException`. It is a client disconnect, not a server
 * fault. Remove this exception once Next keeps that guard: the process hook
 * test in error-reporter.test.ts then no longer sees the uncaught error.
 *
 * An HTTP client response cut by an upstream server carries the same code and
 * message but is created in node:_http_client, so it still ends the process.
 */
function isClientAbortedRequest(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, message, stack } = error as { code?: unknown; message?: unknown; stack?: unknown };
  if (code !== "ECONNRESET" || message !== "aborted" || typeof stack !== "string") return false;
  const origin = stack.split("\n").map((line) => line.trim()).find((line) => line.startsWith("at "));
  return origin !== undefined && /^at (?:.+ \()?node:_http_server:\d+:\d+\)?$/.test(origin);
}

/**
 * Installs process-level reporters once per target (idempotent under HMR).
 *
 * An `uncaughtException` handler replaces Node's default "log and crash";
 * a server kept alive after one is in an undefined state. We report (bounded
 * by a timeout so a dead DSN cannot hang the crash) and then exit non-zero so
 * the platform restarts the worker. The only exception is a client that left
 * before its request was answered (see `isClientAbortedRequest`): the server
 * logs a warning and keeps serving.
 */
export function installProcessErrorHooks(
  options: {
    target?: ProcessErrorTarget;
    exit?: (code: number) => void;
  } = {}
) {
  const target: ProcessErrorTarget | undefined =
    options.target ??
    (typeof process !== "undefined" && typeof process.on === "function"
      ? process
      : undefined);
  if (!target || installedTargets.has(target)) {
    return;
  }
  installedTargets.add(target);

  // `process.exit` est indisponible dans l'Edge Runtime et une reference
  // statique casse le bundle Edge d'instrumentation.ts : on y accede via
  // globalThis, et le hook n'est de toute facon installe que cote Node.
  const exit =
    options.exit ??
    ((code: number) => {
      const runtime = globalThis as {
        process?: { exit?: (code: number) => void };
      };
      runtime.process?.exit?.(code);
    });

  target.on("uncaughtException", (error) => {
    if (isClientAbortedRequest(error)) {
      console.warn(ERROR_REPORTER_LOG_PREFIX, "client left before its request was answered; the server keeps serving");
      return;
    }
    console.error(ERROR_REPORTER_LOG_PREFIX, "uncaughtException", sanitizedForLog(error));
    const report = reportErrorAndWait({
      error,
      source: "process.uncaughtException",
    });
    const timeout = new Promise<void>((resolve) => {
      setTimeout(resolve, UNCAUGHT_EXCEPTION_REPORT_TIMEOUT_MS).unref?.();
    });
    void Promise.race([report, timeout]).finally(() => exit(1));
  });
  target.on("unhandledRejection", (reason) => {
    reportError({
      error: reason,
      source: "process.unhandledRejection",
    });
  });
}
