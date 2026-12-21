import { buildDeducedTakeoffPreparation } from "@/lib/takeoff/preparation-from-dossier";
import type { TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { createTakeoffPreparationSnapshot, type TakeoffPreparation, type TakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { toPreparationPlanSource, type PreparationPlanFile } from "@/lib/takeoff/preparation-sources";

/** A plan copy's row as a hand analysis reads it (the columns a preparation's plan source is built from). */
export type HandAnalysisPlanFile = PreparationPlanFile & { updated_at: string; metadata: Record<string, unknown> | null };

/**
 * The snapshot a hand analysis seals: the preparation deduced from the dossier for this one plan (its copy, the digest
 * of its bytes, the pages the affaire's confirmed preparation retains), « tout mesurer », analysis only, without any
 * engine: no execution selection, no
 * level, the automatic provider preference. The readers of an analysis's plan (the detail of a poste, the bytes route)
 * read it as they read a reading's snapshot. Throws when the preparation is not ready, which a single confirmed plan is.
 */
export function buildHandAnalysisSnapshot(input: {
  file: HandAnalysisPlanFile; contentSha256: string; pages: readonly number[]; confirmedBy: string; confirmedAt: string;
  /** The revision of the affaire's confirmed preparation that names this plan. */
  preparationRevision: number;
  planAreas?: readonly TakeoffPlanArea[];
  scope?: TakeoffPreparation["scope"];
  source?: TakeoffPreparation["sources"][number];
}): TakeoffPreparationSnapshot {
  const source = { ...toPreparationPlanSource(input.file), active: true, confirmed: true,
    ...(input.source && { plan_scope: input.source.plan_scope, drawing_view: input.source.drawing_view, view_scales: input.source.view_scales, page_triage: input.source.page_triage,
      reviewed_views: input.source.reviewed_views, reviewed_page_count: input.source.reviewed_page_count,
      sealed_page_count: input.source.sealed_page_count }),
    content_hash: input.contentSha256, pages: [...input.pages] };
  const deduced = buildDeducedTakeoffPreparation({ sources: [source], planSetId: input.file.plan_set_id });
  const preparation: TakeoffPreparation = {
    ...deduced,
    ...((input.scope || input.planAreas?.length) && {
      scope: { ...input.scope ?? deduced.scope, plan_areas: [...input.planAreas ?? []] },
    }),
    processing: { level: null, provider: "auto" },
  };
  const projected = input.scope?.instruction?.mode === "areas" && input.source?.document_id === input.file.id;
  const snapshot = createTakeoffPreparationSnapshot({ preparation, confirmedBy: input.confirmedBy, confirmedAt: input.confirmedAt,
    revision: input.preparationRevision, dispatchedUnit: projected });
  return projected ? { ...snapshot, hand_plan_id: input.file.id } : snapshot;
}
