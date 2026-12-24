"use server";

import { PLAN_SELECTION_LIMIT } from "@/lib/takeoff/plan-selection-limit";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { mapSupabaseError } from "@/lib/http/api-response";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import {
  assumeTakeoffLaunchRequest, launchTakeoffRelaunch, stopTakeoffLaunchRequest,
} from "@/lib/takeoff/launch-request-server";
import { readAffaireTakeoffZone } from "@/lib/takeoff/affaire-takeoff-zone-server";
import { cancelTakeoffLaunchRequest } from "@/lib/takeoff/launch-cancel-server";
import { chatGptPreferencesSchema } from "@/lib/ai/chatgpt-model-preferences";
import { takeoffLaunchPaymentChoiceSchema, takeoffPaymentChoiceSchema } from "@/lib/takeoff/payment-choice";
import { readTakeoffPaymentOptions } from "@/lib/takeoff/payment-server";
import { takeoffPaymentSettingsChanged } from "@/lib/takeoff/payment-mandate-server";
import { planReadingChoicesSchema } from "@/lib/takeoff/plan-reading-choices";
import { readPlanReadingReceipt } from "@/lib/takeoff/relaunch-command-server";
import { readRelaunchPlanChoice } from "@/lib/takeoff/relaunch-plan-choice-server";

// Identifiers are compared as text by the replay of a launch (its receipt is JSON): one spelling, lower case.
const uuidSchema = z.string().uuid().transform((value) => value.toLowerCase());

// The automatic start of the takeoff (launch requests). The affaire's page and its dialogues call these; reading the
// state never spends anything, only these gestures do.

const takeoffLaunchStateSchema = z.object({ projectId: uuidSchema });
/** The request, the revision of its mandate and the action its options showed: a gesture is refused when either moved. */
const assumeTakeoffLaunchSchema = z.object({ projectId: uuidSchema, requestId: uuidSchema, seenRevision: z.number().int().nonnegative(),
  action: z.enum(["take_on", "resume"]), paymentChoice: takeoffPaymentChoiceSchema.optional(),
  expectedPlan: chatGptPreferencesSchema.extend({ authorizationId: z.string().min(1).max(200) }).optional() });
const relaunchTakeoffSchema = z.object({
  projectId: uuidSchema,
  planSetId: uuidSchema,
  preparationRevision: z.number().int().positive(),
  /** One key per click, kept by the dialogue across a double click, a timeout and a reload of the answer. */
  intentKey: uuidSchema,
  /**
   * The analysis it replaces: a relaunch, and a command that reads a plan added to the dossier since, always name it;
   * null for the affaire's first analysis.
   */
  predecessorJobId: uuidSchema.nullable(),
  /** One analysis per plan (lot 3): the plans it reads; by default the plans of the analysis it replaces. */
  planFileIds: z.array(uuidSchema).min(1).max(PLAN_SELECTION_LIMIT).nullish(),
  choices: planReadingChoicesSchema.optional(),
  expectedPlanRequests: z.record(uuidSchema, uuidSchema.nullable()).optional(),
  paymentChoice: takeoffLaunchPaymentChoiceSchema.optional(),
}).refine(input => !input.choices || !input.paymentChoice?.customCeiling,
  "Une relecture ciblée utilise le plafond du profil.");
const readTakeoffPaymentOptionsSchema = z.object({
  projectId: uuidSchema,
  live: z.boolean().optional(),
  viewer: z.object({ tenantId: uuidSchema, userId: uuidSchema }).optional(),
});

/** `live` reads the plan's models from ChatGPT again: only the member's « Recharger les réglages » asks for it. */
export async function readTakeoffPaymentOptionsAction(input: z.input<typeof readTakeoffPaymentOptionsSchema>) {
  return runSafeTakeoffAction(async () => {
    const { projectId, live, viewer } = readTakeoffPaymentOptionsSchema.parse(input);
    const context = await getAuthenticatedContext();
    // A tab can retain a previous member's preferences after the session changed in another tab.
    if (viewer && (viewer.tenantId !== context.tenantId || viewer.userId !== context.userId)) {
      throw takeoffPaymentSettingsChanged("Le compte ou l’entreprise active a changé. Actualisez la page du métré.");
    }
    return readTakeoffPaymentOptions({ ...context, projectId }, live ? "live" : "cached");
  }, "Les réglages IA du métré n’ont pas pu être lus.");
}

const stopTakeoffSchema = z.object({ projectId: uuidSchema, requestId: uuidSchema });
const relaunchPlanChoiceSchema = z.object({ projectId: uuidSchema, predecessorJobId: uuidSchema, singlePlan: z.boolean(),
  planSetId: uuidSchema.optional() });

export async function readRelaunchPlanChoiceAction(input: z.input<typeof relaunchPlanChoiceSchema>) {
  return runSafeTakeoffAction(async () => {
    const { projectId, predecessorJobId, singlePlan, planSetId } = relaunchPlanChoiceSchema.parse(input);
    return readRelaunchPlanChoice(await getAuthenticatedContext(), projectId, predecessorJobId, singlePlan, planSetId);
  }, "Impossible de lire les plans à relancer.");
}

/** The takeoff's zone on the affaire's page, read again while it is shown: reading never spends nor writes. */
export async function readAffaireTakeoffZoneAction(input: z.input<typeof takeoffLaunchStateSchema>) {
  return runSafeTakeoffAction(async () => {
    const { projectId } = takeoffLaunchStateSchema.parse(input);
    return readAffaireTakeoffZone(await getAuthenticatedContext(), projectId);
  }, "Impossible de lire le métré de l'affaire. Rechargez la page.");
}

/** « Reprendre avec mon forfait » / « Prendre en charge avec mon forfait », on the Mac where the member is connected. */
export async function assumeTakeoffLaunchRequestAction(input: z.input<typeof assumeTakeoffLaunchSchema>) {
  return runSafeTakeoffAction(async () => {
    const parsed = assumeTakeoffLaunchSchema.parse(input);
    const requestHeaders = await headers();
    const result = await assumeTakeoffLaunchRequest({ context: await getAuthenticatedContext(), ...parsed,
      host: requestHeaders.get("host"), protocol: requestHeaders.get("x-forwarded-proto") });
    revalidatePath(`/dashboard/affaires/${parsed.projectId}`);
    return result;
  }, "Impossible de prendre en charge le métré. Rechargez l'affaire avant de réessayer.");
}

/** A relaunch from the takeoff's options: a new request and a new job, on the subscription of the member who clicks. */
export async function readPlanReadingReceiptAction(projectId: string, intentKey: string) {
  return runSafeTakeoffAction(async () => readPlanReadingReceipt(await getAuthenticatedContext(),
    uuidSchema.parse(projectId), uuidSchema.parse(intentKey)), "Impossible de retrouver le reçu de lecture.");
}

export async function relaunchTakeoffAction(input: z.input<typeof relaunchTakeoffSchema>) {
  return runSafeTakeoffAction(async () => {
    const parsed = relaunchTakeoffSchema.parse(input);
    const requestHeaders = await headers();
    const result = await launchTakeoffRelaunch({ context: await getAuthenticatedContext(), ...parsed,
      host: requestHeaders.get("host"), protocol: requestHeaders.get("x-forwarded-proto") });
    revalidatePath(`/dashboard/affaires/${parsed.projectId}`);
    revalidatePath(`/dashboard/affaires/${parsed.projectId}/takeoff`);
    return result;
  }, "Impossible de relancer le métré. Consultez l'activité du métré avant de réessayer.");
}

/** « Arrêter le reste du métré »: the plans of the running request not read yet are stopped, those read stay. */
export async function stopTakeoffLaunchRequestAction(input: z.input<typeof stopTakeoffSchema>) {
  return runSafeTakeoffAction(async () => {
    const parsed = stopTakeoffSchema.parse(input);
    const result = await stopTakeoffLaunchRequest({ context: await getAuthenticatedContext(), ...parsed });
    revalidatePath(`/dashboard/affaires/${parsed.projectId}`);
    revalidatePath(`/dashboard/affaires/${parsed.projectId}/takeoff`);
    return result;
  }, "Impossible d'arrêter le métré. Consultez l'activité du métré avant de réessayer.");
}

/**
 * « Annuler ce lancement »: a launch that has not started is set aside for good; the takeoff's options then launch again
 * with the current preparation.
 */
export async function cancelTakeoffLaunchRequestAction(input: z.input<typeof stopTakeoffSchema>) {
  return runSafeTakeoffAction(async () => {
    const parsed = stopTakeoffSchema.parse(input);
    const result = await cancelTakeoffLaunchRequest({ context: await getAuthenticatedContext(), ...parsed });
    revalidatePath(`/dashboard/affaires/${parsed.projectId}`);
    revalidatePath(`/dashboard/affaires/${parsed.projectId}/takeoff`);
    return result;
  }, "Impossible d'annuler le lancement du métré. Rechargez l'affaire avant de réessayer.");
}

const adoptProposalSchema = z.object({
  projectId: uuidSchema, proposalId: uuidSchema, retainedId: uuidSchema,
  entryRevision: z.number().int().nonnegative(), decisionRevision: z.number().int().nonnegative(),
  marksRevision: z.number().int().nonnegative(), planTotal: z.number().positive().lt(1_000_000_000),
});

export async function adoptPlanProposalAction(input: z.input<typeof adoptProposalSchema>) {
  return runSafeTakeoffAction(async () => {
    const command = adoptProposalSchema.parse(input);
    const { supabase, tenantId } = await getAuthenticatedContext();
    const { data, error } = await supabase.rpc("adopt_takeoff_plan_proposal", {
      p_tenant_id: tenantId, p_project_id: command.projectId, p_proposal_id: command.proposalId,
      p_retained_id: command.retainedId, p_entry_revision: command.entryRevision,
      p_decision_revision: command.decisionRevision, p_marks_revision: command.marksRevision,
      p_plan_total: command.planTotal,
    });
    if (error) throw mapSupabaseError(error, "Impossible de retenir cette proposition.");
    return z.enum(["applied", "stale"]).parse(data);
  }, "Impossible de retenir cette proposition.");
}
