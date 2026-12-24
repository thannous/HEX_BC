"use client";

import type { ClaudeKeyView } from "@/lib/ai/access/claude-key-offer";
import type {
  ApiKeyAccessState, ApiKeySaveResult, ApiKeyTestResult, AiAnalysisPreferences,
} from "@/lib/ai/access/contracts";

// The browser side of « Mon profil › Clé API ». The key is sent once, in the
// body of a same-origin PUT; no response, URL, cookie or storage carries it back.

import type { AiCeilings } from "@/lib/ai/request-ceilings";
import { userErrorMessage } from "@/lib/http/user-error-message";

const OPENAI_KEY = "/api/ai-access/api-key";
const CLAUDE_KEY = "/api/ai-access/claude-key";

export class AiAccessApiError extends Error {
  constructor(message: string, readonly code: string | null, readonly status: number) {
    super(message);
    this.name = "AiAccessApiError";
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store", ...init, headers: init?.body ? { "content-type": "application/json" } : undefined,
  });
  const body = await response.json().catch(() => null) as { ok?: boolean; data?: T; error?: { code?: string; message?: string } } | null;
  if (!response.ok || !body?.ok) {
    throw new AiAccessApiError(body?.error?.message ?? "La demande n’a pas abouti. Réessayez.", body?.error?.code ?? null, response.status);
  }
  return body.data as T;
}

export const aiAccessApi = {
  state: () => request<ApiKeyAccessState>(OPENAI_KEY),
  refreshModels: () => request<ApiKeyAccessState>(OPENAI_KEY, { method: "PATCH" }),
  saveCeilings: (ceilings: AiCeilings, offerId: string) => request<ApiKeyAccessState>(OPENAI_KEY, {
    method: "PATCH", body: JSON.stringify({ ceilings, offerId }),
  }),
  saveAnalysisPreferences: (preferences: AiAnalysisPreferences, connectionId: string | null) => request<ApiKeyAccessState>(OPENAI_KEY, {
    method: "PATCH", body: JSON.stringify({ ...preferences, connectionId }),
  }),
  save: (key: string, testModel: string | null = null) => request<ApiKeySaveResult>(OPENAI_KEY, {
    method: "PUT", body: JSON.stringify({ provider: "openai", key, testModel }),
  }),
  test: (model: string) => request<ApiKeyTestResult>(`${OPENAI_KEY}/test`, {
    method: "POST", body: JSON.stringify({ provider: "openai", model }),
  }),
  remove: () => request<ApiKeyAccessState>(OPENAI_KEY, { method: "DELETE" }),
};

export const claudeKeyApi = {
  state: () => request<ClaudeKeyView>(CLAUDE_KEY),
  save: (key: string) => request<ClaudeKeyView>(CLAUDE_KEY, { method: "PUT", body: JSON.stringify({ key }) }),
  remove: () => request<ClaudeKeyView>(CLAUDE_KEY, { method: "DELETE" }),
};

export function aiAccessErrorMessage(error: unknown) {
  return userErrorMessage(error, "La demande n’a pas abouti. Réessayez.");
}

const dateTime = new Intl.DateTimeFormat("fr-FR", { dateStyle: "short", timeStyle: "short" });

/** « 18/11/2026 14:32 ». */
export function formatAccessDate(iso: string) {
  return dateTime.format(new Date(iso));
}
