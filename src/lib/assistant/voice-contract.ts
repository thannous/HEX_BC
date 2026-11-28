import { formatUsdCeiling, OPENAI_LIVE_PRICING } from "@/lib/ai/access/openai-pricing";
import type { AiBillingSource } from "@/lib/ai/access/contracts";
import type { assistantTurnSettingsSchema } from "@/lib/assistant/conversation";
import type { AssistantScreen } from "@/lib/assistant/prompt";
import type { AssistantSessionContext } from "@/lib/assistant/session-context";
import type { z } from "zod";

export const VOICE_MAX_SECONDS = 600;
export const VOICE_SILENCE_MS = 60_000;
export const VOICE_MAX_CALLS = 24;
export const VOICE_MAX_OUTPUT_BYTES = 48 * 1024;
export const VOICE_PLAN_UNAVAILABLE = "Le forfait ChatGPT n’est pas disponible pour la voix. Enregistrez une clé API OpenAI dans Mon profil, puis sélectionnez-la dans Accès IA.";
export const VOICE_KEY_PRICE = `Voix · ${formatUsdCeiling(OPENAI_LIVE_PRICING.activeNanoUsdPerMinute)}/min active, facturation à la seconde, ${VOICE_MAX_SECONDS / 60} min max. Modèle délégué facturé en plus.`;

export type VoiceHistory = Array<{ role: "user" | "assistant"; content: string }>;
export type VoiceScope =
  | { kind: "affaire"; projectId: string; threadId: string | null; screen: AssistantScreen }
  | { kind: "page"; context: AssistantSessionContext };

export type VoiceStart = {
  userId: string;
  tenantId: string;
  scope: VoiceScope;
  history: VoiceHistory;
  aiSettings: z.infer<typeof assistantTurnSettingsSchema>;
};

export type VoiceSessionAnswer = { id: string; sessionId: string; sdp: string; source: AiBillingSource; remainingMs: number };
export type VoiceToolOutput = string | Array<Record<string, unknown>>;
export type VoiceToolResult = { output: VoiceToolOutput; activity?: string };
