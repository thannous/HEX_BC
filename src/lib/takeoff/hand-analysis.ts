import { buildDeducedTakeoffPreparation } from "@/lib/takeoff/preparation-from-dossier";
import { createTakeoffPreparationSnapshot, type TakeoffPreparation, type TakeoffPreparationSnapshot } from "@/lib/takeoff/preparation";
import { getPreparationPlanSourceVersion, toPreparationPlanSource, type PreparationPlanFile } from "@/lib/takeoff/preparation-sources";

/** A plan copy's row as a hand analysis reads it (the columns a preparation's plan source is built from). */
export type HandAnalysisPlanFile = PreparationPlanFile & { updated_at: string; metadata: Record<string, unknown> | null };

/**
 * The pages a member retained for this plan in « Préparer le métré », in ascending order: those of the draft's source for
 * this very copy (same file identity), whether or not the plan is ticked there. Null when nothing is retained: the
 * whole plan is opened.
 */
export function retainedHandAnalysisPages(draft: TakeoffPreparation | null, file: HandAnalysisPlanFile): number[] | null {
  const source = draft?.sources.find((entry) => entry.kind === "plan" && entry.document_id === file.id);
  if (!source || source.source_version !== getPreparationPlanSourceVersion(file)) return null;
  const pages = [...new Set(source.pages_before_deduplication ?? source.pages)].sort((a, b) => a - b);
  return pages.length ? pages : null;
}

/**
 * The snapshot a hand analysis seals: the preparation deduced from the dossier for this one plan (its copy, the digest
 * of its bytes, its retained pages), « tout mesurer », analysis only, without any engine: no execution selection, no
 * level, the automatic provider preference. The readers of an analysis's plan (the detail of a poste, the bytes route)
 * read it as they read a reading's snapshot. Throws when the preparation is not ready, which a single confirmed plan is.
 */
export function buildHandAnalysisSnapshot(input: {
  file: HandAnalysisPlanFile; contentSha256: string; pages: readonly number[]; confirmedBy: string; confirmedAt: string;
}): TakeoffPreparationSnapshot {
  const source = { ...toPreparationPlanSource(input.file), active: true, confirmed: true,
    content_hash: input.contentSha256, pages: [...input.pages] };
  const preparation: TakeoffPreparation = {
    ...buildDeducedTakeoffPreparation({ sources: [source], planSetId: input.file.plan_set_id }),
    processing: { level: null, provider: "auto" },
  };
  return createTakeoffPreparationSnapshot({ preparation, confirmedBy: input.confirmedBy, confirmedAt: input.confirmedAt, revision: 1 });
}
