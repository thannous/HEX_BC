import type { z } from "zod";

import type { TakeoffApiError as TakeoffApiErrorShape, TakeoffLevel } from "@/lib/takeoff/types";
import { isRecord, toNonEmptyString } from "@/lib/value-guards";

type TakeoffApiErrorMetadata = Pick<
  TakeoffApiErrorShape,
  "retryable" | "jobId" | "level"
>;

export const TAKEOFF_READ_REQUEST_TIMEOUT_MS = 10_000;
export const TAKEOFF_WRITE_REQUEST_TIMEOUT_MS = 60_000;

export class TakeoffApiError extends Error {
  readonly status: number;
  readonly details: unknown;
  readonly code: string | null;
  readonly retryable: boolean;
  readonly jobId: string | null;
  readonly level: TakeoffLevel | string | null;

  constructor(
    message: string,
    status: number,
    details: unknown,
    code: string | null,
    metadata: TakeoffApiErrorMetadata = {}
  ) {
    super(message);
    this.name = "TakeoffApiError";
    this.status = status;
    this.details = details;
    this.code = code;
    this.retryable = metadata.retryable ?? false;
    this.jobId = metadata.jobId ?? null;
    this.level = metadata.level ?? null;
  }
}

export function isTakeoffApiError(error: unknown): error is TakeoffApiError {
  return error instanceof TakeoffApiError;
}

function toErrorMessage(payload: unknown, fallbackMessage: string): string {
  if (isRecord(payload)) {
    if (isRecord(payload.error)) {
      const nested = toNonEmptyString(payload.error.message);
      if (nested) return nested;
    }

    const rootMessage = toNonEmptyString(payload.message);
    if (rootMessage) return rootMessage;
  }

  return fallbackMessage;
}

function extractErrorCode(payload: unknown): string | null {
  if (!isRecord(payload)) return null;

  if (isRecord(payload.error)) {
    return toNonEmptyString(payload.error.code);
  }

  return toNonEmptyString(payload.code);
}

function extractErrorDetails(payload: unknown): unknown {
  if (!isRecord(payload)) return null;

  if (isRecord(payload.error)) {
    if (Object.prototype.hasOwnProperty.call(payload.error, "details")) {
      return payload.error.details;
    }
  }

  if (Object.prototype.hasOwnProperty.call(payload, "details")) {
    return payload.details;
  }

  return null;
}

function extractErrorRetryable(payload: unknown): boolean {
  if (!isRecord(payload)) return false;

  if (isRecord(payload.error) && typeof payload.error.retryable === "boolean") {
    return payload.error.retryable;
  }

  const details = extractErrorDetails(payload);
  if (isRecord(details) && typeof details.retryable === "boolean") {
    return details.retryable;
  }

  return false;
}

function extractErrorJobId(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined;

  if (isRecord(payload.error)) {
    const nested = toNonEmptyString(payload.error.jobId);
    if (nested) return nested;
  }

  const details = extractErrorDetails(payload);
  if (isRecord(details)) {
    const detailsJobId = toNonEmptyString(details.jobId);
    if (detailsJobId) return detailsJobId;

    const detailsSnakeJobId = toNonEmptyString(details.job_id);
    if (detailsSnakeJobId) return detailsSnakeJobId;
  }

  return undefined;
}

function extractErrorLevel(payload: unknown): TakeoffLevel | string | undefined {
  if (!isRecord(payload)) return undefined;

  if (isRecord(payload.error)) {
    const nested = toNonEmptyString(payload.error.level);
    if (nested) return nested;
  }

  const details = extractErrorDetails(payload);
  if (isRecord(details)) {
    const detailsLevel = toNonEmptyString(details.level);
    if (detailsLevel) return detailsLevel;
  }

  return undefined;
}

function buildErrorMetadata(payload: unknown): TakeoffApiErrorMetadata {
  return {
    retryable: extractErrorRetryable(payload),
    jobId: extractErrorJobId(payload),
    level: extractErrorLevel(payload),
  };
}

function unwrapSuccessfulEnvelopePayload(
  payload: unknown,
  fallbackMessage: string
): unknown {
  if (!isRecord(payload)) return payload;

  if (
    Object.prototype.hasOwnProperty.call(payload, "ok") &&
    payload.ok === false
  ) {
    throw new TakeoffApiError(
      toErrorMessage(payload, fallbackMessage),
      200,
      extractErrorDetails(payload),
      extractErrorCode(payload),
      buildErrorMetadata(payload)
    );
  }

  if (Object.prototype.hasOwnProperty.call(payload, "data")) {
    return payload.data;
  }

  return payload;
}

function unwrapValidatedTakeoffEnvelope(payload: unknown): unknown {
  if (!isRecord(payload) || payload.ok !== true
    || !Object.prototype.hasOwnProperty.call(payload, "data")
    || Object.prototype.hasOwnProperty.call(payload, "error")) {
    throw new TakeoffApiError(
      "La réponse du serveur est invalide. Relisez les données avant toute nouvelle action.",
      502, null, "TAKEOFF_INVALID_RESPONSE", { retryable: false }
    );
  }
  return payload.data;
}

async function readJsonPayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export async function requestTakeoffJson<T>(
  path: string,
  init: RequestInit,
  fallbackMessage: string,
  strictEnvelope = false
): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const timeoutMs =
    method === "GET"
      ? TAKEOFF_READ_REQUEST_TIMEOUT_MS
      : TAKEOFF_WRITE_REQUEST_TIMEOUT_MS;
  const controller = new AbortController();
  const callerSignal = init.signal;
  let timedOut = false;

  const abortFromCaller = () => {
    controller.abort(callerSignal?.reason);
  };

  if (callerSignal?.aborted) {
    abortFromCaller();
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }

  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  let response: Response;
  let payload: unknown;
  try {
    response = await fetch(path, {
      credentials: "same-origin",
      ...init,
      signal: controller.signal,
    });
    payload = await readJsonPayload(response);
  } catch (error) {
    if (timedOut) {
      throw new TakeoffApiError(
        "Le chargement prend trop de temps. Vérifiez votre connexion puis réessayez.",
        408,
        { path, timeout_ms: timeoutMs },
        "TAKEOFF_REQUEST_TIMEOUT",
        { retryable: true }
      );
    }

    throw error;
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }

  if (!response.ok) {
    throw new TakeoffApiError(
      toErrorMessage(payload, fallbackMessage),
      response.status,
      extractErrorDetails(payload),
      extractErrorCode(payload),
      buildErrorMetadata(payload)
    );
  }

  return (strictEnvelope ? unwrapValidatedTakeoffEnvelope(payload)
    : unwrapSuccessfulEnvelopePayload(payload, fallbackMessage)) as T;
}

/** Reads a `{ ok, data }` envelope with plain `Error`s whose message is the server's, or `failure`. */
export async function readTakeoffEnvelope<T>(path: string, init: RequestInit, schema: z.ZodType<T>, failure: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { credentials: "same-origin", ...init, headers: { accept: "application/json", ...(init.headers ?? {}) } });
  } catch (error) {
    // A network failure carries the browser's own (English) message: never shown as is.
    if (init.signal?.aborted) throw error;
    throw new Error(failure);
  }
  const body = await response.json().catch(() => null) as { ok?: boolean; data?: unknown; error?: { message?: unknown } } | null;
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error?.message === "string" && body.error.message.trim() ? body.error.message : failure);
  }
  const parsed = schema.safeParse(body.data);
  if (!parsed.success) throw new Error(failure);
  return parsed.data;
}

/**
 * Sends a request of the screen and reads its `{ ok, data }` envelope against `schema`. A refusal keeps the server's
 * message, status, code and details; a network failure, a timeout or an answer off its contract gives `failure`.
 */
export async function callTakeoffApi<T>(path: string, init: RequestInit, schema: z.ZodType<T>, failure: string, timeoutMs: number): Promise<T> {
  let response: Response;
  try {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    response = await fetch(path, { credentials: "same-origin", ...init, signal,
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) } });
  } catch {
    // A network failure carries the browser's own (English) message: never shown as is.
    throw new TakeoffApiError(failure, 0, null, null);
  }
  const body = await response.json().catch(() => null) as unknown;
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  if (!response.ok || !isRecord(body) || body.ok !== true) {
    const message = typeof error?.message === "string" && error.message.trim() ? error.message : failure;
    throw new TakeoffApiError(message, response.status, error?.details ?? null, typeof error?.code === "string" ? error.code : null);
  }
  const parsed = schema.safeParse(body.data);
  if (!parsed.success) throw new TakeoffApiError(failure, response.status, null, null);
  return parsed.data;
}
