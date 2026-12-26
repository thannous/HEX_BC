import "server-only";

import { PDFDocument } from "pdf-lib";
import type { TakeoffPdfChunk } from "./chunking";
import type { ReadingView } from "./drawing-view";
import { isSupportingView } from "./drawing-view";
import { canOutlinePage } from "./scope-restrictions";
import { appendMaskedPage, retainedFrames } from "./scoped-pdf-server";
import { layoutFrames, scaleBook } from "./sheet-zones";
import type { DownloadedTakeoffFile } from "./source-loader";
import { preparationPageScale } from "./vectors/worker-server";

/** The loader already verified the original digest. A chunk uses local page numbers, the saved scope never does. */
export async function automaticChunk(source: DownloadedTakeoffFile, chunk: TakeoffPdfChunk, views: (ReadingView | undefined)[]) {
  const snapshot = source.preparationSnapshot!;
  const { sources, scope } = snapshot.preparation;
  const plans = new Map(sources.filter(plan => plan.active && plan.confirmed && plan.kind === "plan")
    .map(plan => [plan.document_id, plan]));
  const originals = new Map(source.originalPdfSources?.flatMap(({ document, bytes }) =>
    document.kind === "plan_file" ? [[document.plan_file_id, new Uint8Array(bytes)] as const] : []));
  const pages = await Promise.all(views.map(async (view, offset) => {
    const index = chunk.startPage - 1 + offset;
    const ref = source.sourceDocumentsByPage?.[index];
    const plan = ref?.kind === "plan_file" && plans.get(ref.plan_file_id);
    const page = source.sourcePageNumbersByPage?.[index];
    if (!plan || !plan.content_hash || !page || (plan.pages.length && !plan.pages.includes(page))) {
      throw new Error("Impossible de rattacher la feuille à un plan confirmé.");
    }
    const areas = (scope.plan_areas ?? []).filter(area => area.document_id === plan.document_id && area.page === page);
    const book = scaleBook(plan);
    const sheet = book?.sheets.find(entry => entry.page === page);
    if (areas.some(area => area.source_sha256 !== plan.content_hash) || (sheet && book?.sha256 !== plan.content_hash)) {
      throw new Error("Le tracé ou les échelles ne correspondent plus au plan confirmé.");
    }
    // A layout only locates views. Preserve their shared context and every explicit scope mask.
    const layout = view === "combined" && sheet?.reading === "combined" ? layoutFrames(sheet) : undefined;
    const frames = !layout && canOutlinePage(plan, page) ? retainedFrames(sheet) : [];
    const kind = frames.length ? "implantation" as const : view;
    const scales = frames.length ? sheet!.zones.filter(zone => zone.include).map(({ bounds, ratio }) => ({ bounds, ratio })) : [];
    const scale = !sheet && !isSupportingView(kind) ? await preparationPageScale(snapshot, plan.document_id, page, originals.get(ref.plan_file_id)) : null;
    return { index, kind, areas, frames, sheet,
      guide: { page: offset + 1, original: page, role: isSupportingView(kind) ? "recoupement" : "mesure",
        contour: areas.length > 0, denominator: scale, frames: scales, layout } };
  }));
  let bytes: Uint8Array | undefined;
  // A whole page can link to an unmasked original in another chunk. Never copy
  // its PDF objects if any page of a contributing plan is restricted.
  const restricted = (scope.plan_areas ?? []).some(area => plans.has(area.document_id))
    || [...plans.values()].some(plan => scaleBook(plan)?.sheets.some(s => s.reading !== "combined"));
  if (restricted) {
    const input = new Uint8Array(source.bytes);
    const output = await PDFDocument.create();
    const deadline = Date.now() + 60_000;
    for (const { index, areas, frames, sheet } of pages) {
      await appendMaskedPage(output, input, index + 1, areas, frames, deadline, { scales: sheet });
    }
    bytes = await output.save();
  }
  return {
    bytes, views: pages.map(row => row.kind),
    instructions: [
      "PAGES DU FRAGMENT. Seules les parties visibles sont retenues. Les blancs masqués sont hors périmètre.",
      "denominator = échelle 1/N. frames = cadres indépendants en points PDF depuis le haut gauche, chacun au 1/ratio indiqué.",
      ...(pages.some(row => row.guide.layout) ? [
        "layout = repérage des vues complémentaires [gauche, haut, droite, bas] entre 0 et 1. Lire ces vues ensemble. Un seul relevé par ouvrage, même visible dans plusieurs cadres.",
      ] : []),
      "Ne jamais étendre une échelle à un autre cadre. Sans cote ni échelle vérifiable, signaler le manque. Recoupement sans cumul.",
      JSON.stringify(pages.map(row => row.guide)), "",
    ].join("\n"),
  };
}
