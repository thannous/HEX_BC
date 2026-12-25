"use server";

import { headers } from "next/headers";

import { assertLocalChatGptHost } from "@/lib/ai/chatgpt-local-auth";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { mayOperate } from "@/lib/takeoff/count-marks-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import type { TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";

import {
  loadTakeoffPreparation, saveTakeoffPreparation, confirmTakeoffPreparation, confirmTakeoffPreparationForHandMeasure, assistTakeoffPreparation, getTakeoffPreparationSourcePreview,
  rankTakeoffSheets, getTakeoffPageTriageAvailability, loadTakeoffComparisonAreas, loadTakeoffExecutionPreview, proposeTakeoffPageTriage, proposeTakeoffPlanArea, readPlanAreaOffer,
} from "@/lib/takeoff/preparation-server";
import type { TakeoffPreparation, TakeoffPreparationProfile } from "@/lib/takeoff/preparation";
import { loadTakeoffPreparationProfiles, saveTakeoffPreparationProfile } from "@/lib/takeoff/preparation-profiles-server";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { sheetCardOffered } from "@/lib/takeoff/sheet-look/offered-server";

/** Whether the AI card of a sheet can be asked here: the member's own machine, a company that has it, their right to ask. The route decides again. */
async function offersSheetCard(projectId: string) {
  const asked = await headers();
  assertLocalChatGptHost(asked.get("host"), asked.get("x-forwarded-proto"));
  const { tenantId } = await getAuthenticatedTakeoffContext();
  return await sheetCardOffered(tenantId) && mayOperate(await requireAffaireAccess(projectId, "read"));
}

/**
 * Everything the preparation panel reads, in one request when it opens: the preparation, the business profiles,
 * the page triage availability and the ChatGPT selection. Next.js sends a page's Server Actions one at a time, so a
 * read sent later by a step (they used to read when they appeared) went in front of the save, the assistance or the
 * page triage the person asked for, and kept « Enregistrement… » on screen for as long as it took (TI-720).
 * Each part fails on its own; an unavailable ChatGPT selection reads as none, and so does the AI card.
 */
export async function loadTakeoffPreparationPanelAction(projectId: string, planSetId?: string) {
  const [preparation, profiles, pageTriage, chatGpt, sheetCard] = await Promise.all([
    runSafeTakeoffAction(() => loadTakeoffPreparation(projectId, planSetId)),
    runSafeTakeoffAction(() => loadTakeoffPreparationProfiles()),
    runSafeTakeoffAction(() => getTakeoffPageTriageAvailability(projectId)),
    loadTakeoffExecutionPreview().catch(() => null),
    offersSheetCard(projectId).catch(() => false),
  ]);
  return { preparation, profiles, pageTriage, chatGpt, sheetCard };
}

export async function saveTakeoffPreparationAction(input: {
  projectId: string; draft: TakeoffPreparation; expectedRevision: number | null;
}) {
  return runSafeTakeoffAction(() => saveTakeoffPreparation(input));
}

export async function loadTakeoffExecutionPreviewAction(input?: { projectId: string; paymentChoice: TakeoffPaymentChoice }) {
  return runSafeTakeoffAction(() => loadTakeoffExecutionPreview(input));
}

export async function confirmTakeoffPreparationAction(input: {
  projectId: string; expectedRevision: number; expectedExecutionFingerprint?: string; planFileIds?: string[]; paymentChoice?: TakeoffPaymentChoice;
}) {
  return runSafeTakeoffAction(() => confirmTakeoffPreparation({ ...input, requireExplicitConfirmations: true }));
}

/** « Confirmer sans lancer »: the plans confirmed to be measured by hand, with no subscription, payment or reading. */
export async function confirmTakeoffPreparationForHandMeasureAction(input: {
  projectId: string; expectedRevision: number; planFileIds?: string[];
}) {
  return runSafeTakeoffAction(() => confirmTakeoffPreparationForHandMeasure(input));
}

export async function assistTakeoffPreparationAction(input: Parameters<typeof assistTakeoffPreparation>[0]) {
  return runSafeTakeoffAction(() => assistTakeoffPreparation(input));
}

export async function saveTakeoffPreparationProfileAction(input: { profile: TakeoffPreparationProfile; expectedVersion: number | null }) {
  return runSafeTakeoffAction(() => saveTakeoffPreparationProfile(input));
}

export async function getTakeoffPreparationSourcePreviewAction(input: { projectId: string; documentId: string; page?: number }) {
  return runSafeTakeoffAction(() => getTakeoffPreparationSourcePreview(input));
}

export async function readPlanAreaOfferAction(projectId: string) {
  return runSafeTakeoffAction(() => readPlanAreaOffer(projectId));
}

export async function proposeTakeoffPlanAreaAction(input: Parameters<typeof proposeTakeoffPlanArea>[0]) {
  return runSafeTakeoffAction(() => proposeTakeoffPlanArea(input));
}

export async function loadTakeoffComparisonAreasAction(projectId: string) {
  return runSafeTakeoffAction(() => loadTakeoffComparisonAreas(projectId));
}

export async function rankTakeoffSheetsAction(input: { projectId: string; documentId: string; sourceVersion: string }) {
  return runSafeTakeoffAction(() => rankTakeoffSheets(input));
}

export async function proposeTakeoffPageTriageAction(input: { projectId: string; expectedRevision: number; documentId: string }) {
  return runSafeTakeoffAction(() => proposeTakeoffPageTriage(input));
}
