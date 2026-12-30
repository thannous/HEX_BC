import "server-only";

import { isApiKeyError, type ApiKeyErrorCode } from "@/lib/ai/access/api-key-errors";
import type { AiAccessOwner } from "@/lib/ai/access/api-key-store";
import { claudeKeyAccess } from "@/lib/ai/access/claude-api";
import type { LookFailure, SheetLookReader } from "./reader";

const FAILURES: Partial<Record<ApiKeyErrorCode, LookFailure>> = {
  AI_KEY_REFUSED: "KEY", AI_KEY_MODEL_FORBIDDEN: "KEY", AI_KEY_WORKSPACE: "KEY", AI_KEY_MISSING: "KEY",
  // The key was not even sent, but asking again would not help either: the member has something to do in their profile.
  AI_KEY_CHANGED: "KEY", AI_KEY_PROFILE_PROTECTION: "KEY", AI_KEY_PROFILE_MISMATCH: "KEY",
  AI_KEY_KEYCHAIN_LOCKED: "KEY", AI_KEY_KEYCHAIN_UNAVAILABLE: "KEY", AI_KEY_KEYCHAIN_FAILED: "KEY",
  AI_KEY_SPEND_LIMIT: "CREDIT", AI_KEY_RETENTION: "RETENTION", AI_KEY_RATE_LIMITED: "BUSY", AI_KEY_UNREACHABLE: "BUSY",
  AI_KEY_REQUEST_REJECTED: "REJECTED", AI_KEY_RESPONSE_LOST: "LOST",
};

/** Why a request brought no answer, and its cost: 0 when nothing was billed, null when nobody knows. Not for what `beforeSend` throws. */
export function lookFailureOf(error: unknown): { failure: LookFailure; costNanoUsd: number | null } {
  return isApiKeyError(error) ? { failure: FAILURES[error.code] ?? "FAILED", costNanoUsd: error.costNanoUsd } : { failure: "FAILED", costNanoUsd: null };
}

/** The looks paid with a member's own Claude key, the one their price was shown for. */
export function claudeLookReader(owner: AiAccessOwner, connection: { id: string; version: number }): SheetLookReader {
  return { send: (request, beforeSend) => claudeKeyAccess().send(owner, connection, request, { beforeSend }) };
}
