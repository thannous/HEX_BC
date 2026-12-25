import { allotTakeoffVectorPages, compareTakeoffPlansForDispatch, takeoffPlanWeights } from "@/lib/takeoff/launch-request";
import { isPdfPlan } from "@/lib/takeoff/plan-scope";
import type { TakeoffPreparation, TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { measurementPages } from "@/lib/takeoff/scope-restrictions";
import { scaleBook } from "@/lib/takeoff/sheet-zones";
import { pageLeftOut } from "@/lib/takeoff/vectors/page-eligibility";

export const sheetKey = ({ planFileId, page }: { planFileId: string; page: number }) => `${planFileId}:${page}`;

/**
 * The sheets whose card would serve: those the takeoff prepared here reads whole, in its order and up to the pages it reads.
 * A card asked of any other would be paid for nothing. The server opens the plan and decides again. `sources`: as the launch
 * reads them.
 */
export function sheetsToRead(preparation: TakeoffPreparation, sources: readonly TakeoffPreparationSource[]) {
  const entry = ({ document_name: name, document_id: entry_key }: TakeoffPreparationSource) => ({ name, entry_key });
  const plans = sources.filter(({ active, kind, document_id }) => active && kind === "plan" && !document_id.startsWith("upload:"))
    .sort((a, b) => compareTakeoffPlansForDispatch(entry(a), entry(b)));
  // As the launch shares its pages out (splitTakeoffLaunchManifest): a reference takes none.
  const shares = allotTakeoffVectorPages(takeoffPlanWeights(plans).map((weight, index) => (plans[index].plan_scope === "reference" ? 0 : weight)));
  return plans.flatMap((plan, index) => {
    // Read by zones, no page of it is read whole.
    if (!isPdfPlan(plan) || plan.plan_scope === "zone") return [];
    const { document_id: planFileId, document_name: fileName } = plan, hash = plan.content_hash?.toLowerCase(), book = scaleBook(plan);
    const read = measurementPages(plan).filter((page) => !pageLeftOut({ preparation, plan, documentId: planFileId, fileName, page,
      sheet: book?.sheets.find((sheet) => sheet.page === page), matchesPdf: !hash || book?.sha256 === hash })).slice(0, shares[index]);
    const title = fileName.replace(/\.pdf$/i, ""), alone = (plan.sealed_page_count ?? plan.page_count) === 1;
    // The pictures would show what a contour leaves out, on any copy of the same file.
    return read.filter((page) => !preparation.scope.plan_areas?.some((area) => area.page === page && (area.document_id === planFileId || area.source_sha256 === hash)))
      .map((page) => ({ key: sheetKey({ planFileId, page }), planFileId, page, name: alone ? title : `${title} · p. ${page}` }));
  });
}
