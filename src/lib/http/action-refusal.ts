import { ApiError } from "@/lib/http/api-error";

/**
 * What a server action answers when it refuses, for a reason the person must read. In production React
 * replaces the text of an error an action throws (« Minified React error #441 »): only a returned text
 * reaches the screen.
 */
export type ActionRefusal = { ok: false; message: string };

export const SESSION_EXPIRED = "Session expirée. Reconnectez-vous.";

/** Server side: an expected refusal (4xx) becomes the action's answer; an unexpected error is still thrown, and logged. */
export async function answerRefusal<T>(run: () => Promise<T>): Promise<T | ActionRefusal> {
  try {
    return await run();
  } catch (cause) {
    if (cause instanceof ApiError && cause.status < 500) {
      // The default text of a 401 is written for the API, in English.
      return { ok: false, message: cause.status === 401 ? SESSION_EXPIRED : cause.message };
    }
    throw cause;
  }
}

/** Client side: the answer of an action, its refusal thrown with its own text for the caller's `catch`. */
export function accepted<T>(answer: T | ActionRefusal): T {
  if (answer && typeof answer === "object" && "ok" in answer && answer.ok === false) {
    throw new Error((answer as ActionRefusal).message);
  }
  return answer as T;
}

/**
 * Client side: the text to show for a failure. An error thrown by the server carries a digest, never its text; the
 * browser reports a lost connection as a TypeError, in its own words (« Failed to fetch »).
 */
export function actionErrorMessage(cause: unknown, fallback: string) {
  return cause instanceof Error && !(cause instanceof TypeError) && !("digest" in cause) ? cause.message : fallback;
}
