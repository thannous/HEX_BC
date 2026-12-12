import { normalizeMappedRowsForEstimateCreation, type ImportFlowMappedRowInput } from "@/lib/affaires/import-flow";
import { IMPORT_ROW_PROVENANCE_KEY } from "@/lib/imports/payload";
import { describeItemGapFigure, hasItemGapToExamine, itemComparison, itemProofPage } from "@/lib/takeoff/item-comparison";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { asRecord, toNonEmptyString } from "@/lib/value-guards";
import type { Dossier } from "./before-send-documents";
import { figure, type Item } from "./lines";

function targets(items: Item[], select: (metadata: Record<string, unknown>, item: Item) => string | null) {
  const links = new Map<string, string[]>();
  for (const item of items) {
    if (item.item_type !== "line") continue;
    const id = select(asRecord(item.source_metadata) ?? {}, item);
    if (!id) continue;
    const group = links.get(id) ?? [];
    group.push(item.id);
    links.set(id, group);
  }
  return links;
}

export function mappedDemands(dossier: Dossier, rows: ImportFlowMappedRowInput[],
  source: { id: string; filename: string }, items: Item[], documentIds: string[]) {
  // Read only the original unit, quantity and provenance. Never use a price calculated by the import preview.
  const normalized = normalizeMappedRowsForEstimateCreation(rows, {
    engine: 3, entry: "preview", marginMultiplier: 1, defaultTaxRateBp: 0, saleCoefficientFo: 1, saleCoefficientMo: 1,
  }, { detectStructure: true });
  const links = targets(items, (meta, item) => item.source_provider === "dpgf" &&
    (!meta.import_id || meta.import_id === source.id) ? toNonEmptyString(meta.mapped_row_id) : null);
  const old = items.filter(i => i.source_provider === "dpgf" && asRecord(i.source_metadata)?.import_id &&
    asRecord(i.source_metadata)?.import_id !== source.id);
  if (old.length) dossier.notes.push(old.length + " ligne(s) d’un import antérieur. Vérifiez l’indice de la DPGF.");
  for (const row of normalized.validLines) {
    const meta = row.sourceMetadata;
    const id = toNonEmptyString(asRecord(meta[IMPORT_ROW_PROVENANCE_KEY])?.source_document_id);
    const piece = id && documentIds.includes(id) ? id : undefined;
    const label = [source.filename, meta.sheet_name, "ligne " + (meta.source_row_number ?? row.rowIndex),
      row.sourcePage && "p. " + row.sourcePage].filter(Boolean).join(" · ");
    const qty = meta.dpgf_source_quantity;
    const status = row.pricingStatus;
    dossier.demands.push({ kind: "DPGF", title: row.title, source: label, targets: links.get(row.mappedRowId),
      unit: toNonEmptyString(meta.dpgf_source_unit), quantity: typeof qty === "number" ? qty : null,
      treatment: status === "included" ? "included" : status === "out_of_scope" ? "excluded" : undefined,
      access: { piece, page: row.sourcePage ?? undefined } });
  }
  dossier.checks.push(normalized.validLines.length + " lignes d’articles de la DPGF rapprochées de la version.");
  if (normalized.invalidLines.length) dossier.notes.push(normalized.invalidLines.length + " ligne(s) DPGF illisibles ou non exploitables.");
  if (!normalized.validLines.length) dossier.notes.push("DPGF sans article exploitable. Impossible de vérifier son périmètre.");
}

export type PlanProofs = Map<string, { label: string; pages: number[] }>;
export function reviewTable(dossier: Dossier, lines: ItemTableResponseLine[], proofs: PlanProofs, items: Item[], mapped: boolean) {
  const links = targets(items, meta => toNonEmptyString(asRecord(meta.takeoff_item_send)?.item_id));
  let retained = 0, pending = 0, unreadable = 0;
  for (const row of lines) {
    const targets = links.get(row.itemId);
    const comparison = itemComparison(row, { wholeAffaire: true });
    const readings = row.readings.filter(r => r.decision?.kind !== "set_aside");
    const page = itemProofPage(readings);
    const origin = page?.reading.answer && proofs.get(page.reading.answer.answerId);
    const access = { poste: row.itemId, ...(origin && page && { plan: page.reading.planKey, page: page.page, lecture: page.reading.answer?.jobId }) };
    const approved = readings.every(r => {
      if (r.attempt || !r.answer || r.answer.unreadablePages.length || r.answer.uncertainty?.partial) return false;
      const source = proofs.get(r.answer.answerId);
      if (!source) return false;
      const used = [...r.answer.observations.flatMap(o => o.page && o.role === "contribution" && !o.row?.isExcluded ? [o.page] : []),
        ...r.verifiedMarks?.pages ?? []];
      return !source.pages.length || used.every(p => source.pages.includes(p));
    });
    const source = origin && page ? origin.label + " · p. " + page.page : "Poste " + row.position;
    if (row.reference && !mapped) dossier.demands.push({ title: row.label, kind: "DPGF", targets,
      source: row.reference.dpgfReference || "Poste " + row.position, quantity: row.reference.quantity, unit: row.expectedUnit, access: { poste: row.itemId } });
    if (row.decision === "set_aside") continue;
    if (!approved || !row.retained || row.retained.partial || !["accepted", "entered"].includes(row.decision)) {
      pending++;
      if (readings.some(r => r.answer?.unreadablePages.length || r.answer?.uncertainty?.planUnavailable)) unreadable++;
      continue;
    }
    const value = row.retained;
    retained++;
    dossier.demands.push({ kind: "Métré", title: row.label, targets, source, quantity: value.quantity, unit: value.unit, access });
    if (hasItemGapToExamine(row, comparison) && row.reference) {
      const reading = comparison.gap ? "Lecture des plans · " + describeItemGapFigure(comparison.gap) : "";
      dossier.cards.push({ ...access, titre: "Écart du métré avec la DPGF · " + row.label, niveau: "controle",
        constat: [source, "DPGF " + figure(row.reference.quantity) + " " + (row.expectedUnit ?? "unité à préciser"),
          "Quantité retenue " + figure(value.quantity) + " " + value.unit, reading].filter(Boolean).join(" · ") });
    }
  }
  if (pending) dossier.notes.push(pending + " poste(s) de métré sans quantité complète validée sur les indices retenus" +
    (unreadable ? ", dont " + unreadable + " avec des pages illisibles" : "") + ".");
  if (!retained) dossier.notes.push("Aucun métré validé exploitable. Comparaison des quantités au devis impossible.");
  else dossier.checks.push(retained + " poste(s) de métré validés comparés au devis, avec les écarts de la DPGF disponibles.");
}
