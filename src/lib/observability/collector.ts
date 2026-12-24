// What the server (error-reporter.ts) and the browser (screen-errors.ts) share: the shape of a report, and how a
// collector takes it. Loaded on every screen: it stays small, and imports nothing.

export const ERROR_REPORTER_LOG_PREFIX = "[error-reporter]";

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

/**
 * The collector the browser may know. Each name is written out: Next puts the value in the browser's code, at build
 * time, only where it reads `process.env.NAME` as such.
 */
export function publicErrorReportingDsn(): string {
  return process.env.NEXT_PUBLIC_ERROR_REPORTING_DSN?.trim() || process.env.NEXT_PUBLIC_SENTRY_DSN?.trim() || "";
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

/** Where an event goes and what is sent. `sentryAuth` is what a Sentry collector asks for, in a header or in the address. */
export function collectorRequest(dsn: string, event: ReportedErrorEvent): {
  url: string;
  body: string;
  sentryAuth?: Record<string, string>;
} {
  const sentry = parseSentryDsn(dsn);
  if (!sentry) return { url: dsn, body: JSON.stringify(event) };
  return {
    url: sentry.storeUrl,
    sentryAuth: { sentry_version: "7", sentry_client: "hex-bc-error-reporter/1.0", sentry_key: sentry.publicKey },
    body: JSON.stringify({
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
    }),
  };
}
