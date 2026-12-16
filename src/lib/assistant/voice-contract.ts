import { formatUsdCeiling, OPENAI_LIVE_PRICING } from "@/lib/ai/access/openai-pricing";
import type { AiBillingSource } from "@/lib/ai/access/contracts";
import type { assistantTurnSettingsSchema } from "@/lib/assistant/conversation";
import { aiCeiling, formatAiCeiling, type CeilingSource } from "@/lib/ai/request-ceilings";
import type { AssistantPage } from "@/lib/assistant/page-context";
import type { AssistantSessionContext } from "@/lib/assistant/session-context";
import { z } from "zod";

import { assistantMaterialDraftViewSchema, assistantWorkflowSchema, assistantWorkflowScope, type AssistantMaterialDraftView } from "./workflow-contract";

export const VOICE_MAX_SECONDS = 600;
export const VOICE_SILENCE_MS = 60_000;
export const VOICE_MAX_CALLS = 24;
export const VOICE_MAX_OUTPUT_BYTES = 48 * 1024;
/**
 * The bodies of the voice session's routes, bounded from their schemas as the page serializes them (`JSON.stringify`),
 * where one UTF-16 unit takes at most 6 bytes (a control character or a lone surrogate is written \uXXXX; any other
 * unit, at most 3 bytes of UTF-8).
 *
 * An update of the page's material draft (`assistantMaterialDraftViewSchema`, TI-744) is the largest update: 50 lines
 * `{"id":1000000,"productType":"…"}` of 31 bytes plus 200 units × 6 bytes = 1 231 bytes each, 61 655 bytes with the
 * draft's own id; with the session's id, `"blocked":"pending"` and a revision of 16 digits, 61 770 bytes. 64 KiB
 * leaves 3 766 bytes. A line selection or the takeoff item with its sheet handle takes under 200 bytes.
 */
export const VOICE_UPDATE_MAX_BYTES = 64 * 1024;
/**
 * The start keeps the 128 KiB it had for its offer (64 000 units of SDP) and history (8 messages of 2 000 units), and
 * adds 64 KiB for the material draft it now carries, at most 61 655 bytes as above.
 */
export const VOICE_START_MAX_BYTES = 128 * 1024 + 64 * 1024;
export const VOICE_PLAN_UNAVAILABLE = "Le forfait ChatGPT n’est pas disponible pour la voix. Enregistrez une clé API OpenAI dans Mon profil, puis sélectionnez-la dans Accès IA.";
export const VOICE_CLOSE_UNCONFIRMED = "La fermeture de la session vocale n’a pas été confirmée.";
const retryDate = new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "medium", timeZone: "Europe/Paris" });
export function voiceCloseUnconfirmed(expiresAt: number, now = Date.now()) {
  return VOICE_CLOSE_UNCONFIRMED + (expiresAt > now
    ? ` Vous pourrez redémarrer au plus tard le ${retryDate.format(expiresAt)} (heure de Paris).`
    : " Vous pouvez redémarrer la voix.");
}
export const voiceKeyPrice = (source?: CeilingSource) => `Voix · ${formatUsdCeiling(OPENAI_LIVE_PRICING.activeNanoUsdPerMinute)}/min active, facturation à la seconde, ${VOICE_MAX_SECONDS / 60} min max. Modèle de lecture facturé en plus, plafonné à ${formatAiCeiling(aiCeiling("assistantMessage", source))} par réponse.`;

export const VOICE_KEY_PRICE = voiceKeyPrice();

export type VoiceHistory = Array<{ role: "user" | "assistant"; content: string }>;
/**
 * What a voice session is about, as the composer's label says it, and the affaire's conversation it follows: the server
 * reads that conversation's history itself. Outside an affaire the tab's history comes with the start.
 */
export type VoiceScope = {
  context: AssistantSessionContext;
  conversation?: { projectId: string; threadId: string | null };
};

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
  takeoffPlanRef?: string;
  history: VoiceHistory;
  aiSettings: z.infer<typeof assistantTurnSettingsSchema>;
};

/** The open estimate of a voice session, by the rule of the page tools (`assistantWorkflowScope`). */
export function voiceEstimateVersion(scope: VoiceScope) {
  return assistantWorkflowScope(scope.context, undefined).versionId;
}

/** The page's material draft as a voice session follows it. */
const voiceMaterialStateSchema = z.strictObject({
  blocked: z.enum(["open", "pending"]).nullable(), draft: assistantMaterialDraftViewSchema.nullable(),
});
export type VoiceMaterialState = z.infer<typeof voiceMaterialStateSchema>;

// The item and sheet are one selection: changing the page on the same item invalidates its old handle.
export type VoiceTakeoffState = { takeoffItemId: string | null; takeoffPlanRef?: string };

export const voiceSelectionUpdateSchema = z.union([
  z.strictObject({ id: z.uuid(), versionId: z.uuid(), lineId: z.uuid().nullable(), revision: z.number().int().positive() }),
  /** The item and painted sheet shown together on the takeoff page. */
  z.strictObject({ id: z.uuid(), takeoffItemId: z.uuid().nullable(), takeoffPlanRef: z.uuid().optional(), revision: z.number().int().positive() }),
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
