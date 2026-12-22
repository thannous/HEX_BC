import { hasUnsupportedReferenceFormat } from "./preparation-reference-format";
import { compareCopies, incompatibleCopies } from "./plan-inventory";
import { DEFAULT_DOSSIER_SCOPE_INCLUSION, incompatiblePlanCopies } from "./scope-restrictions";
import { isSameDocument } from "@/lib/takeoff/page-contributions";
import { findPlanRevisionConflicts, getDeclaredPlanReference, hasCyclicPlanRevisionDecisions, inferPlanLogicalReference, validPlanRevisionDecisions } from "@/lib/takeoff/plan-revision-identity";
import { createEmptyTakeoffPreparation, type TakeoffPreparation, type TakeoffPreparationSource } from "@/lib/takeoff/preparation";

export const DETAILED_TAKEOFF_PROCESSING = { level: "C", provider: "chatgpt" } as const;
export { DEFAULT_DOSSIER_SCOPE_INCLUSION };

export function isDossierDefaultSource(source: TakeoffPreparationSource, planSetId: string) {
  return source.kind === "cctp" || source.kind === "dpgf" || (source.kind === "plan" && source.plan_set_id === planSetId);
}

/** Restore the dossier options when opening a preparation that was sealed for one named selection. */
export function restorePlanSetOptions(draft: TakeoffPreparation) {
  for (const source of draft.sources) {
    if (source.kind === "plan" && source.plan_set_id === draft.provenance?.plan_set_id && source.selected_in_plan_set !== undefined) {
      source.active = source.selected_in_plan_set;
      delete source.selected_in_plan_set;
    }
  }
  return draft;
}

export function getDeducedPlanCandidates(sources: readonly TakeoffPreparationSource[]) {
  const plans = sources.filter((source) => source.kind === "plan" && source.selected_in_plan_set === undefined);
  const included = new Set(plans.filter((source) => source.active).map((source) => source.document_id));
  let previousSize = -1;
  while (previousSize !== included.size) {
    previousSize = included.size;
    for (const plan of plans) {
      if (plan.alternate_of && included.has(plan.alternate_of)) included.add(plan.document_id);
    }
  }
  return plans.filter((source) => included.has(source.document_id));
}

export function buildDeducedTakeoffPreparation(input: {
  sources: TakeoffPreparationSource[];
  planSetId: string;
  saved?: TakeoffPreparation | null;
  buildings?: string[];
  lots?: string[];
  zones?: string[];
}): TakeoffPreparation {
  const previous = input.saved;
  const preparation = previous ?? createEmptyTakeoffPreparation();
  const useDefaultObjective = !previous?.provenance && !previous?.objective;
  const legacySelections = new Set(preparation.sources.filter((source) => source.active && source.plan_set_id).map((source) => source.plan_set_id));
  const savedById = new Map(preparation.sources.map((source) => [source.document_id, source]));
  const applySelection = (source: TakeoffPreparationSource) => {
    const saved = savedById.get(source.document_id);
    const result = { ...(saved ?? source) };
    if (source.kind !== "plan") {
      result.active = saved?.active ?? (isDossierDefaultSource(source, input.planSetId) && !hasUnsupportedReferenceFormat(source));
      return result;
    }
    const wasCurrentSet = preparation.provenance ? preparation.provenance.plan_set_id === source.plan_set_id : legacySelections.has(source.plan_set_id);
    const selected = wasCurrentSet ? saved?.active : saved?.selected_in_plan_set;
    const currentSet = source.plan_set_id === input.planSetId;
    result.active = currentSet && (selected ?? true);
    if (currentSet || selected === undefined) delete result.selected_in_plan_set;
    else result.selected_in_plan_set = selected;
    return result;
  };
  const sources = input.sources.map(applySelection);
  // Keep an unavailable selected reference visible so it cannot silently disappear. A file uploaded for a former
  // launch is not in the dossier: it stays with its pages, without a verifiable version, until the member resolves it.
  const currentIds = new Set(sources.map((source) => source.document_id));
  sources.push(...preparation.sources.filter((source) => !currentIds.has(source.document_id)).map((source) =>
    source.document_id.startsWith("upload:") ? { ...source, source_version: "", content_hash: null, confirmed: false } : applySelection(source)));
  // A saved scope is kept as it was confirmed; the default inclusion is only added to a scope that names nothing.
  const { buildings, lots, networks, levels, zones, inclusions } = preparation.scope;
  const namesScope = [buildings ?? [], lots, networks, levels, zones, inclusions].some((entries) => entries.length > 0);
  return {
    ...preparation,
    provenance: {
      kind: "dossier", rule_version: 1, converted_from_legacy: preparation.provenance?.converted_from_legacy ?? Boolean(previous), plan_set_id: input.planSetId,
      brief_context: { buildings: input.buildings ?? [], lots: input.lots ?? [], zones: input.zones ?? [] },
    },
    objective: useDefaultObjective ? "measure_all" : preparation.objective,
    processing: DETAILED_TAKEOFF_PROCESSING,
    scope: namesScope ? preparation.scope : {
      ...preparation.scope,
      inclusions: [DEFAULT_DOSSIER_SCOPE_INCLUSION],
      confirmed: false,
    },
    sources,
    conventions: useDefaultObjective ? {
      unit: null, unit_mode: "per_item", measurement_basis: "documentary_evidence", calibration: null, purchase: null, confirmed: false,
    } : preparation.conventions,
    destination: preparation.destination.kind === "analysis_only"
      ? { ...preparation.destination, estimate_version_id: null }
      : preparation.destination,
  };
}

/**
 * Every retained version of a plan back to its own selection (a version set aside, an identical copy), as the member
 * chose it: what a sealing reads again before the revision choices apply. Returns them.
 */
export function reopenDeducedPlanCandidates(sources: TakeoffPreparationSource[]) {
  const plans = getDeducedPlanCandidates(sources);
  for (const plan of plans) {
    plan.active = true;
    plan.pages = plan.pages_before_deduplication ?? plan.pages;
    delete plan.alternate_of;
    delete plan.pages_before_deduplication;
  }
  return plans;
}

export function resolveDeducedPlanVersions(preparation: TakeoffPreparation, {
  combineIdenticalPlans = true,
}: { combineIdenticalPlans?: boolean } = {}): TakeoffPreparation {
  const draft = structuredClone(preparation);
  const plans = reopenDeducedPlanCandidates(draft.sources);
  const choices = validPlanRevisionDecisions(plans, draft.plan_revision_decisions ?? []);
  draft.plan_revision_decisions = choices;
  if (hasCyclicPlanRevisionDecisions(plans, choices) || findPlanRevisionConflicts(plans, choices).length) return draft;
  const retained = new Map<string, (typeof plans)[number]>();
  const byId = new Map(plans.map((plan) => [plan.document_id, plan]));
  for (const plan of plans) {
    const declared = getDeclaredPlanReference(plan);
    plan.declared_logical_document_id = declared;
    plan.logical_document_id = declared ?? inferPlanLogicalReference(plan);
    plan.inferred_logical_reference = !declared;
  }
  for (const choice of choices) {
    if (choice.choice === "distinct") continue;
    const [keep, omit] = choice.choice === "left" ? [choice.left, choice.right] : [choice.right, choice.left];
    const kept = byId.get(keep.document_id)!;
    const omitted = byId.get(omit.document_id)!;
    const reference = [kept, omitted].find((plan) => plan.declared_logical_document_id) ?? kept;
    const logicalReference = reference.logical_document_id ?? inferPlanLogicalReference(reference, true);
    for (const plan of [kept, omitted]) {
      plan.logical_document_id = logicalReference;
      plan.inferred_logical_reference = logicalReference !== plan.declared_logical_document_id || !logicalReference;
    }
    omitted.active = false;
    omitted.alternate_of = keep.document_id;
  }
  const calibrationId = draft.conventions.calibration?.document_id;
  const activePlans = combineIdenticalPlans ? plans.filter((plan) => plan.active).sort((a, b) => compareCopies(a, b, calibrationId)) : [];
  const conflicts = incompatiblePlanCopies(activePlans, draft.scope?.plan_areas);
  for (const source of activePlans) {
    if (!source.content_hash) continue;
    const prior = retained.get(source.content_hash);
    if (!prior) {
      retained.set(source.content_hash, source);
      continue;
    }
    // Never combine a conflicting manual interpretation, calibration or selection silently.
    if (conflicts.has(source.content_hash) || incompatibleCopies(prior, source, calibrationId)) continue;
    // Keep an explicit scope when the retained copy was still implicit.
    if (source.plan_scope) prior.plan_scope ??= source.plan_scope;
    // Preserve both source identities and the combined page selection in the snapshot.
    prior.pages_before_deduplication ??= prior.pages;
    prior.pages = prior.pages.length && source.pages.length ? [...new Set([...prior.pages, ...source.pages])].sort((a, b) => a - b) : [];
    source.active = false;
    source.alternate_of = prior.document_id;
  }
  const representative = (id: string) => {
    const seen = new Set<string>();
    let plan = byId.get(id);
    while (plan && !plan.active && plan.alternate_of && !seen.has(plan.document_id)) {
      seen.add(plan.document_id);
      plan = byId.get(plan.alternate_of);
    }
    return plan?.active ? plan : null;
  };
  if (draft.scope?.plan_areas?.length) {
    draft.scope.plan_areas = draft.scope.plan_areas.map((area) => {
      const original = byId.get(area.document_id);
      const kept = representative(area.document_id);
      // Only identical, verified PDF bytes share the same page coordinates.
      return kept && kept !== original && original?.content_hash === area.source_sha256 && kept.content_hash === area.source_sha256
        ? { ...area, document_id: kept.document_id } : area;
    });
  }
  const pageDocument = (plan: TakeoffPreparationSource) => ({
    plan_file_id: plan.document_id, content_hash: plan.content_hash,
    file_name: plan.document_name, logical_document_id: plan.logical_document_id,
  });
  for (const choice of choices) {
    if (choice.choice !== "distinct") continue;
    const left = representative(choice.left.document_id);
    const right = representative(choice.right.document_id);
    if (left && right && left !== right && isSameDocument(pageDocument(left), pageDocument(right))) {
      const distinct = right.declared_logical_document_id && !left.declared_logical_document_id ? left : right;
      distinct.logical_document_id = `pièce:${distinct.document_id}`;
      distinct.inferred_logical_reference = true;
    }
  }
  return draft;
}
