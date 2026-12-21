import { canOutlinePage } from "./scope-restrictions";
import { scaleBook, scaleSummary } from "./sheet-zones";
import { drawingPageKind, isSupportingView } from "@/lib/takeoff/drawing-view";
import { formatPageSelection, MAX_SELECTED_PAGES } from "@/lib/takeoff/page-selection";
import type { TakeoffPreparation, TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { formatSheetScaleRatio } from "@/lib/takeoff/sheet-scale-input";
import { dimensionSpan } from "@/lib/takeoff/vectors/scale";

/** The ratios retained for the sheets of one file of the preparation. */
export type SheetScales = NonNullable<TakeoffPreparationSource["sheet_scales"]>;

/** A sheet whose ratio a cote pointed on it agrees with, and the file the cote was pointed on. */
export type CheckedSheetScale = { documentId: string; page: number; denominator: number; sha256: string };

/**
 * A file's retained ratios with one sheet's ratio confirmed by a pointed cote. The other sheets keep theirs when they
 * were retained on the same file; ratios retained on another revision of the file do not hold for this one.
 */
export function withConfirmedSheetScale(
  current: SheetScales | undefined,
  sheet: Pick<CheckedSheetScale, "page" | "denominator" | "sha256">,
): SheetScales {
  const kept = current?.sha256 === sheet.sha256 ? current.pages.filter(({ page }) => page !== sheet.page) : [];
  return {
    sha256: sheet.sha256,
    pages: [...kept, { page: sheet.page, denominator: sheet.denominator, basis: "confirmed" as const }]
      .sort((left, right) => left.page - right.page),
  };
}

type Calibration = TakeoffPreparation["conventions"]["calibration"];

/** Same evidence used by preparationCalibration in the vector worker; never attribute a supporting view. */
export function calibrationOrigin(plan: TakeoffPreparationSource, calibration?: Calibration) {
  if (!calibration || calibration.document_id !== plan.document_id || !calibration.page
    || !calibration.reference_length || !calibration.reference_unit || !calibration.measured_span || !calibration.measured_span_unit
    || isSupportingView(drawingPageKind(plan, calibration.page))) return null;
  const line = calibration.reference_line;
  if (!line) return "Cote saisie";
  if ((plan.content_hash && plan.content_hash !== line.source_sha256) || calibration.measured_span_unit !== "pdf_points"
    || Math.abs(dimensionSpan(line.points) - calibration.measured_span) > 1e-6) return null;
  return "Cote pointée";
}

/** Group only sheets with the same ratio AND evidence. "confirmed" covers both typed and checked ratios. */
export function sheetScaleOrigins(plan: TakeoffPreparationSource, calibration?: Calibration) {
  const scale = plan.sheet_scales;
  const sameFile = scale && (!plan.content_hash || scale.sha256 === plan.content_hash);
  const retained = new Map((sameFile ? scale.pages : []).map((row) => [row.page, row]));
  const calibratedPage = calibration?.document_id === plan.document_id ? calibration.page : null;
  const total = plan.sealed_page_count ?? plan.page_count;
  const book = scaleBook(plan);
  // Never expand an unbounded page count just to display the recap.
  const unknown = !plan.pages.length && (total === null || total > MAX_SELECTED_PAGES);
  const pages = plan.pages.length ? plan.pages : unknown
    ? [...new Set([...retained.keys(), ...(calibratedPage ? [calibratedPage] : []), ...book?.sheets.map(s => s.page) ?? []])]
    : Array.from({ length: total ?? 0 }, (_, index) => index + 1);
  const groups = new Map<string, number[]>();
  for (const page of pages) {
    const row = retained.get(page);
    let label = "À confirmer";
    const sheet = book?.sheets.find(entry => entry.page === page);
    if (!canOutlinePage(plan, page)) {
      label = "Recoupement sans mesure";
    } else if (sheet && (!plan.content_hash || book?.sha256 === plan.content_hash)) {
      const retained = sheet.zones.filter(zone => zone.include);
      label = sheet.reading === "combined" ? "Repérage validé · Vues complémentaires"
        : retained.length ? "Cadres vérifiés · " + scaleSummary(retained) : "Aucun cadre à mesurer";
    } else if (calibration && calibratedPage === page) {
      label = calibrationOrigin(plan, calibration) ?? label;
    } else if (row && !isSupportingView(drawingPageKind(plan, page))) {
      const ratio = formatSheetScaleRatio(row.denominator);
      if (row.basis === "cartouche_format") label = ratio + " · Cartouche et format";
      if (row.basis === "confirmed") label = ratio + " · Confirmation manuelle";
    }
    const group = groups.get(label);
    if (group) group.push(page);
    else groups.set(label, [page]);
  }
  const lines = [...groups].map(([label, sheets]) => `p. ${formatPageSelection(sheets)} · ${label}`);
  if (unknown) lines.push(lines.length ? "Autres pages · À confirmer" : "À confirmer");
  return { lines, pending: unknown || groups.has("À confirmer") };
}
