import { useEffect } from "react";

import {
  collectorRequest,
  ERROR_REPORTER_LOG_PREFIX,
  publicErrorReportingDsn,
  type ReportedErrorEvent,
} from "@/lib/observability/collector";

const DELIVERY_TIMEOUT_MS = 10_000;

/**
 * The fixed words of the failures a browser, React and Next name themselves. A report repeats these words and nothing
 * around them: a message may hold a client, an amount or the address of the page, which no list of patterns finds
 * reliably (the server's redaction.ts masks keys and addresses, not a name). The frames say where it happened.
 */
const KNOWN_FAILURE = new RegExp([
  "Cannot (?:read|set) properties of (?:undefined|null)",
  "(?:undefined|null) is not an object",
  "is not (?:a function|a constructor|iterable|defined)",
  "Can't find variable",
  "can't access property",
  "is (?:undefined|null)$",
  "before initialization",
  "Assignment to constant variable",
  "Maximum call stack size exceeded",
  "too much recursion",
  "Invalid (?:array length|time value)",
  "Failed to execute '[A-Za-z]{1,40}' on '[A-Za-z]{1,40}'",
  "Failed to fetch",
  "Load failed",
  "NetworkError when attempting to fetch resource",
  "Failed to load chunk",
  "Loading (?:CSS )?chunk",
  "An unexpected response was received from the server",
  "Minified React error #\\d{1,4}",
].join("|"));

// A script of the build. The page's own address, which an inline script gives, is not one.
const BUILD_FRAME = /(\/_next\/static\/[\w./~%()[\]-]+\.js)(?:\?[^\s:]*)?(:\d+:\d+)/g;

const textOf = (value: unknown) => typeof value === "string" ? value.slice(0, 20_000) : "";

/** What a report says of an error shown on a screen: only what the build, the browser, React or Next wrote. */
export function screenErrorEvent(error: unknown, source: string): ReportedErrorEvent {
  const { name, message, stack, digest } = (error ?? {}) as Record<string, unknown>;
  const frames = [...textOf(stack).matchAll(BUILD_FRAME)].slice(0, 30).map(([, script, position]) => `at ${script}${position}`);
  return {
    source,
    name: /^(?:[A-Z][A-Za-z]{0,60})?(?:Error|Exception)$/.test(textOf(name)) ? textOf(name) : "Error",
    message: KNOWN_FAILURE.exec(textOf(message))?.[0] ?? "Message withheld",
    ...(frames.length > 0 ? { stack: frames.join("\n") } : {}),
    // Next's own reference for an error of the server: a number.
    ...(/^\d{1,20}$/.test(textOf(digest)) ? { digest: textOf(digest) } : {}),
    timestamp: new Date().toISOString(),
  };
}

// What this page has sent, until it is loaded again. « Réessayer » throws a new Error for the same failure.
const sent = new Set<string>();

function reportScreenError(error: unknown, source: string): void {
  try {
    const event = screenErrorEvent(error, source);
    const dsn = publicErrorReportingDsn();
    if (!dsn) {
      console.error(ERROR_REPORTER_LOG_PREFIX, event);
      return;
    }
    // The server has reported it (instrumentation.ts), with its route; it has a collector whenever the browser has one.
    if (event.digest) return;
    const failure = [event.source, event.name, event.message, event.stack].join("\n");
    if (sent.has(failure)) return;
    sent.add(failure);

    const { url: address, body, sentryAuth } = collectorRequest(dsn, event);
    const url = new URL(address);
    // In the address and as plain text, as Sentry accepts it: with a header or JSON the browser would first ask the
    // collector for permission (a second request, which a generic collector may not answer).
    for (const [name, value] of Object.entries(sentryAuth ?? {})) url.searchParams.set(name, value);
    void fetch(url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8" },
      body,
      // The page's address opens a customer's quote; a collector on our own domain would get the session cookie.
      referrerPolicy: "no-referrer",
      credentials: "omit",
      // The person may leave the error screen at once.
      keepalive: true,
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    }).catch(() => {});
  } catch {
    // A report that fails must not break the screen that shows the error.
  }
}

/** For a screen that shows an error: reports it once it is displayed. */
export function useScreenErrorReport(error: unknown, source: string): void {
  useEffect(() => reportScreenError(error, source), [error, source]);
}
