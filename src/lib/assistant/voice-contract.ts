import { formatUsdCeiling, OPENAI_LIVE_PRICING } from "@/lib/ai/access/openai-pricing";
import type { AiBillingSource } from "@/lib/ai/access/contracts";
import type { assistantTurnSettingsSchema } from "@/lib/assistant/conversation";
import { ASSISTANT_KEY_CEILING } from "@/lib/assistant/request-settings";
import type { AssistantPage } from "@/lib/assistant/page-context";
import type { AssistantScreen } from "@/lib/assistant/prompt";
import type { AssistantSessionContext } from "@/lib/assistant/session-context";
import { z } from "zod";

import { assistantMaterialDraftViewSchema, assistantWorkflowSchema, assistantWorkflowScope, type AssistantMaterialDraftView } from "./workflow-contract";

export const VOICE_MAX_SECONDS = 600;
export const VOICE_SILENCE_MS = 60_000;
export const VOICE_MAX_CALLS = 24;
export const VOICE_MAX_OUTPUT_BYTES = 48 * 1024;
export const VOICE_PLAN_UNAVAILABLE = "Le forfait ChatGPT n’est pas disponible pour la voix. Enregistrez une clé API OpenAI dans Mon profil, puis sélectionnez-la dans Accès IA.";
export const VOICE_CLOSE_UNCONFIRMED = "La fermeture de la session vocale n’a pas été confirmée.";
const retryDate = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "medium", timeZone: "Europe/Paris" });
export function voiceCloseUnconfirmed(expiresAt: number, now = Date.now()) {
  return VOICE_CLOSE_UNCONFIRMED + (expiresAt > now
    ? ` Vous pourrez redémarrer au plus tard le ${retryDate.format(expiresAt)} (heure de Paris).`
    : " Vous pouvez redémarrer la voix.");
}
export const VOICE_KEY_PRICE = `Voix · ${formatUsdCeiling(OPENAI_LIVE_PRICING.activeNanoUsdPerMinute)}/min active, facturation à la seconde, ${VOICE_MAX_SECONDS / 60} min max. Modèle de lecture facturé en plus, plafonné à ${formatUsdCeiling(ASSISTANT_KEY_CEILING)} par réponse.`;

export type VoiceHistory = Array<{ role: "user" | "assistant"; content: string }>;
export type VoiceScope =
  | { kind: "affaire"; projectId: string; threadId: string | null; screen: AssistantScreen }
  | { kind: "page"; context: AssistantSessionContext };

export type VoiceStart = {
  userId: string;
  tenantId: string;
  scope: VoiceScope;
  page?: AssistantPage;
  selectedLineId?: string | null;
  materialDraftOnPage?: boolean;
  materialDraftBlocked?: "open" | "pending";
  materialDraft?: AssistantMaterialDraftView;
  takeoffItemId?: string | null;
  history: VoiceHistory;
  aiSettings: z.infer<typeof assistantTurnSettingsSchema>;
};

/** The open estimate of a voice session, by the rule of the page tools (`assistantWorkflowScope`). */
export function voiceEstimateVersion(scope: VoiceScope) {
  return assistantWorkflowScope(scope.kind === "page" ? scope.context
    : { kind: "project", projectId: scope.projectId, screen: scope.screen }, undefined).versionId;
}

/** The page's material draft as a voice session follows it. */
const voiceMaterialStateSchema = z.strictObject({
  blocked: z.enum(["open", "pending"]).nullable(), draft: assistantMaterialDraftViewSchema.nullable(),
});
export type VoiceMaterialState = z.infer<typeof voiceMaterialStateSchema>;

export const voiceSelectionUpdateSchema = z.union([
  z.strictObject({ id: z.uuid(), versionId: z.uuid(), lineId: z.uuid().nullable(), revision: z.number().int().positive() }),
  /** The item whose detail the takeoff page shows, for the guided review of the gaps. */
  z.strictObject({ id: z.uuid(), takeoffItemId: z.uuid().nullable(), revision: z.number().int().positive() }),
  /**
   * The page's material draft (TI-744): why it would refuse a new one, and the open draft it shows to correct, as a
   * written question carries them. A draft settled or opened during the session changes what the next answer may do.
   */
  z.strictObject({ id: z.uuid(), material: voiceMaterialStateSchema, revision: z.number().int().positive() }),
]);


export type VoiceSessionAnswer = { id: string; sdp: string; source: AiBillingSource };
export type VoiceTermination = { status: "closed" | "unconfirmed"; message?: string };
export const voiceWorkflowEventSchema = z.strictObject({
  type: z.literal("workflow"), id: z.uuid(), workflow: assistantWorkflowSchema,
});

export type VoiceDisplayEvent =
  | z.infer<typeof voiceWorkflowEventSchema>
  | { type: "activity"; label: string }
  | { type: "answer"; id: string; text: string }
  | { type: "notice"; message: string }
  | ({ type: "ended" } & VoiceTermination);
