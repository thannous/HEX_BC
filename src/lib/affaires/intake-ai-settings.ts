import { z } from "zod";
import type { AiBillingSource } from "@/lib/ai/access/contracts";
import { chatGptReasoningEffortSchema } from "@/lib/ai/chatgpt-model-preferences";
import type { AiRequestSourceOptions } from "@/lib/ai/request-settings";

export const AFFAIRE_BRIEF_PROMPT_VERSION = "dos01_affaire_brief_v13";

const modelAndEffort = {
  model: z.string().trim().min(1).max(200),
  effort: chatGptReasoningEffortSchema.nullable(),
};

export const intakeAiChoiceSchema = z.discriminatedUnion("source", [
  z.object({ source: z.literal("rules_only") }).strict(),
  z.object({ source: z.literal("chatgpt_plan"), ...modelAndEffort, expectedConnectionId: z.string().regex(/^[0-9a-f]{64}$/) }).strict(),
  z.object({ source: z.literal("personal_api_key"), ...modelAndEffort, expectedConnectionId: z.string().min(1).max(200) }).strict(),
]);

export type IntakeAiChoice = z.infer<typeof intakeAiChoiceSchema>;
export const intakeLaunchPhaseSchema = z.enum(["classify", "brief"]);
export type IntakeLaunchPhase = z.infer<typeof intakeLaunchPhaseSchema>;
export type IntakeAiOptions = {
  defaultSource: AiBillingSource | null;
  sources: AiRequestSourceOptions;
  keyConnectionId: string | null;
  planConnectionId: string | null;
  decisionsSelected: boolean;
};
export type IntakePersonalAiReceipt = { source: AiBillingSource; model: string; reasoningEffort: z.infer<typeof chatGptReasoningEffortSchema> | null };
export type IntakeAiReceipt = IntakePersonalAiReceipt | { source: "decisions"; model: string; reasoningEffort: null };
export const INTAKE_AI_COST_ABOVE_HOLD = "Analyse interrompue : le coût déclaré par OpenAI dépasse la réservation. Les résultats déjà enregistrés sont conservés.";
/**
 * Shown where a piece or a brief was analysed without the AI because the profile names the key, or its source could
 * not be read (decision 2026-12-08).
 */
export const INTAKE_PROFILE_KEY_NEEDS_LAUNCH = "Analyse IA non faite : la source IA de « Mon profil » est votre clé API OpenAI, "
  + "ou elle n’a pas pu être lue. La clé ne sert qu’aux analyses lancées depuis le dossier "
  + "(« Classer les pièces », « Préparer le brief » ou « Relancer l’analyse »).";
/** The code of an analysis or a reading not made for that reason. */
export const INTAKE_PROFILE_KEY_ERROR = "AI_PROFILE_KEY";
export const INTAKE_AI_LEGACY_BUDGET_STOP = "Analyse interrompue : la prochaine demande dépasserait le plafond de 2,00 $ US pour ce lot. Les résultats déjà enregistrés sont conservés.";
export const INTAKE_AI_BUDGET_STOP = "Analyse interrompue car la prochaine demande dépasserait le plafond du lot. Les résultats déjà enregistrés sont conservés.";
const budgetStops = [INTAKE_AI_BUDGET_STOP, INTAKE_AI_LEGACY_BUDGET_STOP, INTAKE_AI_COST_ABOVE_HOLD] as const;
/** A stored error that says a budget stopped the analysis, in any of its wordings. */
export function isIntakeBudgetStop(error: string | null | undefined): error is typeof budgetStops[number] {
  return budgetStops.some(stop => stop === error);
}
