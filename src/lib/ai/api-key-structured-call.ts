import "server-only";

import type { z } from "zod";

import { ApiKeyError } from "@/lib/ai/access/api-key-errors";
import { openAiApiKeyAccess, type ApiKeyStructuredFile } from "@/lib/ai/access/openai-api";
import { formatUsdCeiling } from "@/lib/ai/access/openai-pricing";
import type { ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import type { ChatGptPreferences } from "@/lib/ai/chatgpt-model-preferences";
import type { StructuredCallFile } from "@/lib/ai/structured-call";
import { StructuredAiError } from "@/lib/ai/structured-ai-diagnostic";

/** OpenAI's bound on the files of one request: each under 50 MB, and 50 MB together (guide « PDF files », 2026-12-08). */
export const API_KEY_REQUEST_FILES_MAX_BYTES = 50 * 1024 * 1024;

export const API_KEY_REQUEST_FILES_TOO_LARGE =
  "Les pièces jointes dépassent 50 Mo, la limite d’une demande envoyée avec la clé API OpenAI. Réduisez la sélection.";

/** A structured call's attachments as the key adapter takes them: text goes into the prompt, PDF and images stay files. */
export function apiKeyStructuredInput(prompt: string, attachments: readonly StructuredCallFile[]) {
  const files: ApiKeyStructuredFile[] = [];
  for (const file of attachments) {
    switch (file.mimeType) {
      case "text/plain":
      case "text/csv":
        prompt += `\n\nContenu du document (${file.mimeType}) :\n${Buffer.from(file.data, "base64").toString("utf8")}`;
        break;
      case "application/pdf":
      case "image/png":
      case "image/jpeg":
      case "image/webp":
        files.push({ data: file.data, mimeType: file.mimeType, ...(file.detail ? { detail: file.detail } : {}) });
        break;
      default:
        throw new ApiKeyError("AI_KEY_REQUEST_REJECTED");
    }
  }
  return { prompt, files };
}

/**
 * One structured request on a member's own key, outside any batch: counted then sent on the connection the request
 * was resolved with, within its own ceiling. An unknown cost or a cost over the ceiling is an error, as is an answer
 * that does not fit the schema. Nothing falls back to the ChatGPT plan.
 */
export async function callApiKeyStructured<T>(owner: ChatGptOwner, input: {
  preferences: ChatGptPreferences;
  connection: { id: string; version: number };
  prompt: string;
  files?: readonly StructuredCallFile[];
  schema: z.ZodType<T>;
  ceilingNanoUsd: number;
  outputCap: number;
  minOutputTokens: number;
  timeoutMs: number;
  beforeSend?: () => Promise<void>;
  signal?: AbortSignal;
}): Promise<{ data: T; model: string; reasoningEffort: ChatGptPreferences["reasoningEffort"] }> {
  const request = apiKeyStructuredInput(input.prompt, input.files ?? []);
  const bytes = request.files.reduce((total, file) => total + Buffer.byteLength(file.data, "base64"), 0);
  if (bytes > API_KEY_REQUEST_FILES_MAX_BYTES) throw new StructuredAiError("AI_REQUEST_TOO_LARGE", API_KEY_REQUEST_FILES_TOO_LARGE);
  const api = openAiApiKeyAccess();
  const prepared = await api.prepare(owner, {
    ...input.preferences, ...request, schema: input.schema,
    expectedVersion: input.connection.version, expectedConnectionId: input.connection.id,
    allotmentNanoUsd: input.ceilingNanoUsd, outputCap: input.outputCap, minOutputTokens: input.minOutputTokens, signal: input.signal,
    // Counting the request sends it to OpenAI: the caller's gate runs before the count too, not only before generation.
    ...(input.beforeSend ? { beforeSend: input.beforeSend } : {}),
  });
  const answer = await api.execute<T>(owner, prepared, {
    timeoutMs: input.timeoutMs, signal: input.signal, ...(input.beforeSend ? { beforeSend: input.beforeSend } : {}),
  });
  if (answer.costNanoUsd === null) throw new ApiKeyError("AI_KEY_COST_UNKNOWN");
  if (answer.costNanoUsd > input.ceilingNanoUsd) {
    throw new ApiKeyError("AI_KEY_CEILING_EXCEEDED", {
      detail: { ceiling: formatUsdCeiling(input.ceilingNanoUsd), cost: formatUsdCeiling(answer.costNanoUsd) },
    });
  }
  if (answer.data === null) throw new StructuredAiError("INVALID_ANSWER", "La réponse de l’IA est inexploitable.");
  return { data: answer.data, model: answer.model, reasoningEffort: input.preferences.reasoningEffort };
}
