import { drawingPurpose, isSupportingView } from "@/lib/takeoff/drawing-view";
import type { TakeoffPreparation, TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import type { ZoneSheet } from "@/lib/takeoff/sheet-zones";

/**
 * Why the drawing of a plan's page is not read, or null when it is. One place for the worker, which measures the page, and
 * for what is asked of a sheet before: nobody pays for a sheet that the reading leaves out. `sheet`: the scales confirmed on
 * the page's frames; `matchesPdf`: whether they were on these very bytes.
 */
export function pageLeftOut({ preparation, plan, documentId, fileName, page, sheet, matchesPdf }: {
  preparation?: TakeoffPreparation; plan?: TakeoffPreparationSource; documentId: string | null; fileName: string; page: number; sheet?: ZoneSheet; matchesPdf: boolean;
}): "reference" | "contour" | "scale" | "supporting_view" | null {
  if (plan?.plan_scope === "reference") return "reference";
  // The vector reader consumes the original, unmasked page. It cannot contribute
  // measurements or classifier inputs outside the confirmed contour.
  if (preparation?.measurement_method?.kind === "automatic" && preparation.scope.plan_areas?.some(
    (area) => area.document_id === documentId && area.page === page)) return "contour";
  // The layout can contain several projections of one run, even inside one frame.
  if (sheet && (!matchesPdf || sheet.reading === "combined")) return "scale";
  // A drawn connection or riser is evidence, not a horizontal length or a floor area.
  const kind = drawingPurpose(plan ?? { document_name: fileName }, page);
  return isSupportingView(kind) && !(kind === "mixte" && sheet) ? "supporting_view" : null;
}
