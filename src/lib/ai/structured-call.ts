import type { z } from "zod";

import type { TakeoffLevel } from "@/lib/takeoff/types";

export const CHATGPT_TEXT_BASE64_MAX_LENGTH = 2 * 1024 * 1024;

export type StructuredCallFile = {
  data: string;
  mimeType: string;
  /** How finely the ChatGPT plan reads an image (the transcription reads it at `high`); the provider's default without it. */
  detail?: "low" | "high" | "auto";
};

export type StructuredCallContext = {
  jobId?: string;
  tenantId?: string;
  level?: TakeoffLevel;
  promptVersion?: string;
  model?: string;
};

export type StructuredCallOptions<T> = {
  /** Original PDF page and one-based tile ordinal in an opted-in takeoff schedule. */
  takeoffTile?: { page: number; ordinal: number };
  prompt: string;
  schema: z.ZodType<T>;
  files?: StructuredCallFile[];
  timeoutMs?: number;
  /** Check the dossier and its payer after credential resolution and immediately before transmission. */
  beforeSend?: () => Promise<void>;
  /** Caller cancellation signal, combined with `timeoutMs` on provider requests. */
  signal?: AbortSignal;
  context?: StructuredCallContext;
};

/** `outputTokens` excludes `reasoningTokens`; `totalTokens` counts both with the input. */
export type TokenUsage = {
  inputTokens: number;
  reasoningTokens: number;
  outputTokens: number;
  totalTokens: number;
};

export type StructuredCallResult<T> = {
  data: T;
  tokenCount: number;
  tokenUsage: TokenUsage;
  costCents: number;
  durationMs: number;
  model: string;
  promptVersion: string;
};

export type StructuredCall = <T>(options: StructuredCallOptions<T>) => Promise<StructuredCallResult<T>>;
