import { safeCause } from "@/lib/observability/error-details";
import { redactText, redactValue } from "@/lib/observability/redaction";

export const ERROR_REPORTER_LOG_PREFIX = "[error-reporter]";
const ERROR_REPORT_TIMEOUT_MS = 2_000;

export type ReportedErrorEvent = {
  source: string;
  name: string;
  message: string;
  stack?: string;
  digest?: string;
  /** The codes or names of the error and its causes: « TypeError > ENOTFOUND ». */
  cause?: string;
  context?: Record<string, unknown>;
  timestamp: string;
};

export type ReportErrorInput = {
  error: unknown;
  source: string;
  context?: Record<string, unknown>;
};

function readEnv(name: string): string | undefined {
  if (typeof process === "undefined") return undefined;
  return process.env[name];
}

export function getErrorReportingDsn(): string | null {
  const value =
    readEnv("ERROR_REPORTING_DSN")?.trim() ||
    readEnv("SENTRY_DSN")?.trim() ||
    readEnv("NEXT_PUBLIC_ERROR_REPORTING_DSN")?.trim() ||
    readEnv("NEXT_PUBLIC_SENTRY_DSN")?.trim() ||
    "";
  return value || null;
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

export function normalizeReportedError(error: unknown): {
  name: string;
  message: string;
  stack?: string;
  digest?: string;
} {
  const safeMessage = databaseErrorMessage(error) ?? (isJsonSyntaxError(error) ? "Invalid JSON" : null);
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
 * the address of a page. Every event is redacted before it is logged or delivered.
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

function parseSentryDsn(dsn: string) {
  try {
    const url = new URL(dsn);
    const publicKey = url.username;
    const projectId = url.pathname.replace(/^\/+/, "").split("/")[0];
    if (!publicKey || !projectId || !/^\d+$/.test(projectId)) return null;
    return {
      storeUrl: `${url.protocol}//${url.host}/api/${projectId}/store/`,
      publicKey,
    };
  } catch {
    return null;
  }
}

async function deliverErrorEvent(dsn: string, event: ReportedErrorEvent) {
  const sentry = parseSentryDsn(dsn);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (sentry) {
    headers["X-Sentry-Auth"] = `Sentry sentry_version=7, sentry_client=hex-bc-error-reporter/1.0, sentry_key=${sentry.publicKey}`;
  }
  const body = sentry ? {
    message: event.message,
    level: "error",
    logger: event.source,
    timestamp: event.timestamp,
    extra: { ...event.context, ...(event.cause ? { error_cause: event.cause } : {}) },
    exception: {
      values: [{
        type: event.name,
        value: event.message,
        stacktrace: event.stack
          ? { frames: [{ filename: event.source, context_line: event.stack }] }
          : undefined,
      }],
    },
    tags: event.digest ? { digest: event.digest } : undefined,
  } : event;
  let response: Response | undefined;
  try {
    response = await fetch(sentry?.storeUrl ?? dsn, {
      method: "POST", headers, body: JSON.stringify(body), referrerPolicy: "no-referrer", signal: AbortSignal.timeout(ERROR_REPORT_TIMEOUT_MS),
    });
    if (!response.ok) {
      throw new Error(`${sentry ? "Sentry store" : "Error reporting endpoint"} rejected the event (${response.status}).`);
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
    await deliverErrorEvent(dsn, event);
  } catch (deliveryError) {
    console.error(ERROR_REPORTER_LOG_PREFIX, "delivery failed", deliveryError, event);
  }
}

/** Lets a report finish after the answer: a hosted function may otherwise stop as soon as it has answered. */
export function keepAlive(task: Promise<unknown>): void {
  // What `after` relies on (next/server); this module is also in the browser, where `after` cannot be imported.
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
