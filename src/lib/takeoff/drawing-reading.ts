import { locateUnmeasuredQuantity, type TakeoffPdfChunk } from "./chunking";
import { drawingLabels, drawingMethod, drawingPageKind, isSupportingView, type DrawingKind } from "./drawing-view";
import type { DownloadedTakeoffFile } from "./source-loader";
import type { TakeoffExchange } from "./types";
import { isTakeoffCountUnit } from "./units";

/** The model numbers a fragment from one. The preparation and triage always use original PDF pages. */
export function fragmentViews(source: DownloadedTakeoffFile, chunk: TakeoffPdfChunk) {
  const sources = source.preparationSnapshot?.preparation.sources.filter(row => row.active && row.kind === "plan") ?? [];
  const plans = new Map(sources.map(plan => [plan.document_id, plan]));
  return Array.from({ length: chunk.endPage - chunk.startPage + 1 }, (_, offset) => {
    const index = chunk.startPage - 1 + offset;
    const ref = source.sourceDocumentsByPage?.[index] ?? source.sourceDocument;
    const plan = ref?.kind === "plan_file" ? plans.get(ref.plan_file_id) : sources.length === 1 ? sources[0] : undefined;
    const fileName = source.sourceFileNamesByPage?.[index] ?? source.fileName;
    return drawingPageKind(plan ?? { document_name: fileName }, source.sourcePageNumbersByPage?.[index] ?? index + 1);
  });
}

export function viewInstructions(views: (DrawingKind | undefined)[]) {
  const lines: string[] = [];
  for (const kind of new Set(views)) {
    if (!kind || kind === "autre") continue;
    const pages = views.flatMap((view, index) => view === kind ? [index + 1] : []);
    lines.push("Pages " + pages.join(", ") + " du fragment · " + drawingLabels[kind] + ". " + drawingMethod[kind]);
  }
  if (!lines.length) return "";
  return ["RÔLE DES VUES", ...lines,
    "Cite la page, le repère, le réseau, le DN et les liaisons visibles dans la preuve. Ne complète pas les valeurs manquantes.",
    "Sur une coupe ou un schéma, signale les indications pour contrôle. Pour une longueur, cite uniquement une cote écrite et son unité. Ne cumule pas les représentations d’un équipement.",
    "", ""].join("\n");
}

export function hasLocatedDrawingCheck(exchange: TakeoffExchange, views: (DrawingKind | undefined)[], chunk: TakeoffPdfChunk) {
  return exchange.warnings.some(warning => {
    const found = locateUnmeasuredQuantity(chunk, warning);
    return found !== null && isSupportingView(views[found.index - chunk.startPage + 1]);
  });
}

/** A free reading has no 'alternative' row. Keep evidence as located checks instead of billable quantities. */
export function guardDrawingQuantities(exchange: TakeoffExchange, views: (DrawingKind | undefined)[]): TakeoffExchange {
  if (!views.some(isSupportingView)) return exchange;
  const kept: TakeoffExchange["items"] = [];
  const indices = new Map<number, number>();
  const checks: TakeoffExchange["warnings"] = [];
  exchange.items.forEach((item, index) => {
    const page = item.source_page;
    const kind = page && page <= views.length ? views[page - 1] : "mixte";
    if (!kind || !isSupportingView(kind)) {
      indices.set(index, kept.length);
      kept.push(item);
      return;
    }
    const label = page && page <= views.length ? "Page " + page + " : " + drawingLabels[kind] : "Page à préciser";
    const figure = isTakeoffCountUnit(item.unit) ? item.quantity + " " + item.unit + " à recouper" : "cote écrite à contrôler";
    checks.push({ code: "QUANTITE_A_VERIFIER", severity: "warning",
      message: (label + " · " + item.designation.slice(0, 100) + " · " + figure + " · non compté. " + (item.evidence ?? "")).trim().slice(0, 500) });
  });
  const warnings = exchange.warnings.map(row => row.item_index == null ? row : { ...row, item_index: indices.get(row.item_index) });
  return { ...exchange, items: kept, warnings: [...warnings, ...checks] };
}
