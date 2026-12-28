import { BRIEF_POINT_MAX_LENGTH } from "./brief-limits";
import { briefLotLabels, remapLotSources } from "./brief-lots";
import { selectEffects, updatesInstruction } from "./brief-decisions";
import { readIntakeBriefState } from "./intake-current-brief-server";
import { trackBriefEdits } from "./intake-brief-edits";
import type { BriefTakeoffChoice } from "@/lib/takeoff/brief-takeoff-framing";
import type { TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import type { BriefPlanSelection } from "@/lib/takeoff/brief-plan-choice";
import { conflict, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import {
  affaireIntakeBriefDraftSchema,
  normalizeAffaireIntakeTextList,
  type AffaireIntakeBriefBlockKey,
  type AffaireIntakeBriefDraft,
} from "@/lib/affaires/intake";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { insertAffaireIntakeEvent } from "@/lib/affaires/intake-rows";
import { getComparableBriefPayload, fetchAffaireBriefForProject } from "@/lib/affaires/intake-brief-store";
import type { Json } from "@/types/database";

/** The affaire's brief as its readers see it (owner, admin or director), or null when none was drafted yet. */
export async function readAffaireBriefDraft(projectId: string) {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  const brief = await fetchAffaireBriefForProject({ supabase: context.supabase, projectId: project.id });
  return brief?.draft ?? null;
}

function remapBriefSourcesForEditedDraft(input: {
  previous: AffaireIntakeBriefDraft;
  next: AffaireIntakeBriefDraft;
}) {
  const nextSources: AffaireIntakeBriefDraft["sources"] = [];
  const previousSourcesByKey = new Map<string, AffaireIntakeBriefDraft["sources"]>();

  for (const source of input.previous.sources) {
    if (source.blockKey === "lots") continue;
    const key = `${source.blockKey}:${source.entryIndex}`;
    const list = previousSourcesByKey.get(key);
    if (list) list.push(source);
    else previousSourcesByKey.set(key, [source]);
  }

  const appendSources = (
    blockKey: AffaireIntakeBriefBlockKey,
    previousIndex: number,
    nextIndex: number
  ) => {
    for (const source of previousSourcesByKey.get(`${blockKey}:${previousIndex}`) ?? []) {
      nextSources.push({
        ...source,
        entryIndex: nextIndex,
      });
    }
  };

  if (input.previous.summary === input.next.summary) {
    appendSources("summary", 0, 0);
  }

  if (input.previous.projectObject === input.next.projectObject) {
    appendSources("project_object", 0, 0);
  }

  const remapListBlock = (
    blockKey: "scope" | "assumptions" | "vigilance_points" | "missing_elements",
    previousValues: ReadonlyArray<string>,
    nextValues: ReadonlyArray<string>
  ) => {
    const previousIndexByValue = new Map<string, number>();

    previousValues.forEach((value, index) => {
      previousIndexByValue.set(value, index);
    });

    nextValues.forEach((value, index) => {
      const previousIndex = previousIndexByValue.get(value);
      if (previousIndex !== undefined) {
        appendSources(blockKey, previousIndex, index);
      }
    });
  };

  remapListBlock("scope", input.previous.scope, input.next.scope);
  remapListBlock(
    "assumptions",
    input.previous.assumptions,
    input.next.assumptions
  );
  remapListBlock(
    "vigilance_points",
    input.previous.vigilancePoints,
    input.next.vigilancePoints
  );

  remapListBlock("missing_elements", input.previous.missingElements, input.next.missingElements);
  nextSources.push(...remapLotSources(input.previous.lots, input.next.lots, input.previous.sources));

  for (const source of input.previous.sources) {
    if (
      source.blockKey !== "summary" &&
      source.blockKey !== "project_object" &&
      source.blockKey !== "scope" &&
      source.blockKey !== "lots" &&
      source.blockKey !== "assumptions" &&
      source.blockKey !== "vigilance_points" &&
      source.blockKey !== "missing_elements"
    ) {
      nextSources.push(source);
    }
  }

  return nextSources;
}

export async function resolveAffaireBriefPlanGap(input: {
  projectId: string; entryIndex: number; expectedUpdatedAt: string;
}) {
  // The brief is completed by every reader of the affaire, a director included: read access is enough.
  const { context, project } = await requireAffaireAccess(input.projectId, "read");
  const { data, error } = await createServiceRoleClient().rpc("resolve_affaire_brief_plan_gap", {
    p_project_id: project.id, p_entry_index: input.entryIndex,
    p_expected_updated_at: input.expectedUpdatedAt, p_actor_user_id: context.userId,
  });
  if (error?.code === "40001") throw conflict("Le dossier ou le brief a changé. Actualisez avant de poursuivre.");
  if (error) throw mapSupabaseError(error, "Impossible de mettre à jour le brief.");
  return { changed: data === true };
}

export async function updateAffaireBrief(input: {
  projectId: string;
  expectedUpdatedAt?: string;
  projectObject?: string;
  summary?: string;
  scope?: string[];
  lots?: string[];
  decisionSelection?: string[];
  scopeInstruction?: AffaireIntakeBriefDraft["scopeInstruction"] | null;
  vigilancePoints?: string[];
  assumptions?: string[];
  missingElements?: string[];
}) {
  // The brief is completed by every reader of the affaire, a director included: read access is enough.
  const { context, project } = await requireAffaireAccess(input.projectId, "read");
  const existing = await fetchAffaireBriefForProject({
    supabase: context.supabase,
    projectId: project.id,
  });

  if (!existing) {
    throw notFound("Brief affaire introuvable.");
  }

  const staleMessage = "Le brief a changé. Actualisez avant d’enregistrer vos modifications.";
  if (input.projectObject !== undefined && !input.expectedUpdatedAt) throw conflict(staleMessage);
  if (input.expectedUpdatedAt && input.expectedUpdatedAt !== existing.draft.updatedAt) throw conflict(staleMessage);

  // A note edited on another device changes the input digest, not the brief's updated_at.
  const choosingDecisions = input.decisionSelection !== undefined;
  const review = existing.draft.decisionReview;
  if (choosingDecisions) {
    const selected = review && selectEffects(review, input.decisionSelection!);
    if (!selected || !input.expectedUpdatedAt || existing.draft.status !== "a_confirmer") throw conflict(staleMessage);
    if (selected.some(updatesInstruction) !== Boolean(input.scopeInstruction)) {
      throw conflict("Relisez la consigne proposée avant d’appliquer ces décisions.");
    }
  }
  if ((choosingDecisions || (input.scopeInstruction && existing.draft.pricingScopeProposal)) &&
      await readIntakeBriefState(project.id) !== "current") {
    throw conflict("Le dossier a changé. Actualisez le brief avant de reprendre la synthèse.");
  }

  function editedList(value: string[] | undefined, previous: string[]) {
    return value === undefined ? previous : normalizeAffaireIntakeTextList(value, { maxItems: 12, maxLength: BRIEF_POINT_MAX_LENGTH });
  }

  const missingElements = editedList(input.missingElements, existing.draft.missingElements);
  const resolvedPlans = new Set((existing.draft.resolvedPlanGapIndexes ?? []).map(index => existing.draft.missingElements[index]));
  const resolvedPlanGapIndexes = missingElements.flatMap((item, index) => item === "Plans manquants" && resolvedPlans.has(item) ? [index] : []);
  // Old rules-only briefs repeated the entire lot list in their generated title.
  // Remove only that exact suffix on a scope change. A member's text always wins.
  const previousObject = existing.draft.projectObject;
  const suffix = " · lots " + existing.brief.lots.slice(0, 4).join(", ");
  const lots = input.lots === undefined ? existing.draft.lots : briefLotLabels(input.lots);
  const scopeChanged = JSON.stringify(lots) !== JSON.stringify(existing.draft.lots);
  const object = scopeChanged && !existing.brief.generation_metadata.study_object && previousObject.endsWith(suffix)
    ? previousObject.slice(0, -suffix.length).trim() || previousObject : previousObject;
  const nextDraft = affaireIntakeBriefDraftSchema.parse({
    ...existing.draft,
    projectObject: input.projectObject?.trim() ?? object,
    summary: input.summary?.trim() ?? existing.draft.summary,
    scopeInstruction: input.scopeInstruction === undefined ? existing.draft.scopeInstruction : input.scopeInstruction ?? undefined,
    scope: editedList(input.scope, existing.draft.scope),
    lots,
    vigilancePoints: editedList(input.vigilancePoints, existing.draft.vigilancePoints),
    assumptions: editedList(input.assumptions, existing.draft.assumptions),
    missingElements,
    resolvedPlanGapIndexes,
    status: "a_confirmer",
    confirmedAt: null,
  });

  const contentChanged =
    getComparableBriefPayload(existing.draft) !== getComparableBriefPayload(nextDraft);

  // Keeping the existing list is also a decision when the fiche suggests a different scope.
  const choosingLots = input.lots !== undefined && existing.draft.status === "a_confirmer" &&
    !existing.draft.lotsEdited && Boolean(project.lot_name?.trim());
  if (!contentChanged && !choosingLots && !choosingDecisions) {
    return {
      ok: true,
      status: existing.draft.status,
    } as const;
  }

  const nextSources = remapBriefSourcesForEditedDraft({
    previous: existing.draft,
    next: nextDraft,
  });

  const { data: saved, error } = await context.supabase.rpc("save_affaire_brief_edit", {
    p_project_id: project.id,
    p_brief_id: existing.brief.id,
    p_expected_updated_at: existing.brief.updated_at,
    p_changes: {
      summary: nextDraft.summary,
      scope: nextDraft.scope,
      // The RPC replaces all links. Write compacted indexes and labels together,
      // without turning an unrelated edit into a manual lot decision.
      ...((input.lots !== undefined || JSON.stringify(existing.brief.lots) !== JSON.stringify(nextDraft.lots))
        && { lots: nextDraft.lots }),
      vigilance_points: nextDraft.vigilancePoints,
      assumptions: nextDraft.assumptions,
      missing_elements: missingElements,
      generation_metadata: { ...existing.brief.generation_metadata, resolved_plan_gap_indexes: resolvedPlanGapIndexes,
        ...(review && choosingDecisions && { decision_review: { ...review, accepted: input.decisionSelection } }),
        member_edits: trackBriefEdits(existing.draft, nextDraft, existing.brief.generation_metadata),
        ...(nextDraft.projectObject !== existing.draft.projectObject && { study_object: nextDraft.projectObject }),
        ...(input.lots !== undefined && { lots_edited: true }),
        ...(input.scopeInstruction !== undefined && { scope_instruction: nextDraft.scopeInstruction ?? null,
          ...(!choosingDecisions && existing.draft.pricingScopeProposal && { pricing_scope_proposal: null }) }) } as Json,
    },
    p_sources: nextSources,
  });

  if (error) {
    if (error.message === "INTAKE_BRIEF_INPUT_CHANGED") throw conflict("Le dossier ou une décision a changé. Actualisez le brief.");
    throw internalError("Impossible de mettre à jour le brief affaire.", error);
  }
  if (saved !== true) throw conflict(staleMessage);

  await insertAffaireIntakeEvent({
    supabase: context.supabase,
    uploadId: existing.brief.upload_id,
    actorUserId: context.userId,
    eventType: "brief.updated",
    beforePayload: {
      status: existing.draft.status,
      summary: existing.draft.summary,
      ...(nextDraft.projectObject !== existing.draft.projectObject && { project_object: existing.draft.projectObject }),
    },
    afterPayload: {
      status: "a_confirmer",
      summary: nextDraft.summary,
      ...(nextDraft.projectObject !== existing.draft.projectObject && { project_object: nextDraft.projectObject }),
      scope_count: nextDraft.scope.length,
      assumption_count: nextDraft.assumptions.length,
    },
  });

  return {
    ok: true,
    status: "a_confirmer",
  } as const;
}

export async function readAffaireBriefChoices(input: { projectId: string; paymentChoice?: TakeoffPaymentChoice }) {
  const { context, project } = await requireAffaireAccess(input.projectId, "read");
  const [{ readBriefConfirmationPayerNotice }, { readBriefPlanOptions, readBriefPlanLaunchUnavailable }, { headers }] = await Promise.all([
    import("@/lib/takeoff/launch-payer-server"), import("@/lib/takeoff/brief-plan-choice-server"), import("next/headers"),
  ]);
  const plans = await readBriefPlanOptions(context, project.id);
  // No plan offered: said with its cause when the launch itself is off, so the member is not told to look at their plans.
  if (!plans.length) return { plans, notice: null, unavailable: await readBriefPlanLaunchUnavailable(context) };
  const requestHeaders = await headers();
  const notice = await readBriefConfirmationPayerNotice(context, project, requestHeaders.get("host"),
    input.paymentChoice, requestHeaders.get("x-forwarded-proto"));
  return { plans, notice, unavailable: null };
}

export async function confirmAffaireBrief(input: { projectId: string; expectedUpdatedAt: string; plans: BriefPlanSelection; payerNotice?: string | null; paymentChoice?: TakeoffPaymentChoice;
  framing?: { choice: BriefTakeoffChoice; preparationRevision: number | null }; }) {
  // The brief is completed by every reader of the affaire, a director included: read access is enough.
  const { context, project } = await requireAffaireAccess(input.projectId, "read");
  // One commit for the brief's compare-and-set, its event and the reservation of the affaire's automatic takeoff, which
  // engages the member's subscription only with the payer notice they were shown (launch-request-server.ts).
  const [{ confirmAffaireBriefWithTakeoff }, { headers }] = await Promise.all([
    import("@/lib/takeoff/launch-request-server"), import("next/headers"),
  ]);
  const requestHeaders = await headers();
  const confirmed = await confirmAffaireBriefWithTakeoff({ context, projectId: project.id, expectedUpdatedAt: input.expectedUpdatedAt,
    plans: input.plans, notice: input.payerNotice ?? null, framing: input.framing,
    host: requestHeaders.get("host"), protocol: requestHeaders.get("x-forwarded-proto"),
    ...(input.plans.length && input.paymentChoice ? { paymentChoice: input.paymentChoice } : {}) });
  if (confirmed.outcome === "choice_refused") return { ok: false, code: confirmed.code, message: confirmed.message, takeoff: null,
    ...(confirmed.code === "TAKEOFF_PAYER_NOTICE_CHANGED" && { reloadSettings: true }) } as const;
  if (confirmed.outcome === "analysis_pending") return { ok: false, message: confirmed.message, takeoff: null } as const;
  if (confirmed.outcome === "not_found") {
    throw notFound("Brief affaire introuvable.");
  }
  if (confirmed.outcome === "conflict") {
    throw conflict("Le brief a changé. Actualisez avant de le confirmer.");
  }
  if (confirmed.outcome === "busy") {
    throw conflict("Le dossier est en cours de mise à jour. Actualisez-le, puis confirmez à nouveau.");
  }
  return {
    ok: true,
    status: "confirme",
    takeoff: confirmed.takeoff,
  } as const;
}
