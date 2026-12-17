import { normalizeMappedRowsForEstimateCreation, type ImportFlowMappedRowInput } from "@/lib/affaires/import-flow";
import { IMPORT_ROW_PROVENANCE_KEY } from "@/lib/imports/payload";
import { sameTakeoffDpgfUnit } from "@/lib/takeoff/dpgf-unit";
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
  source: { id: string; filename: string; updated_at?: string | null; sheet_first_row?: number | null }, items: Item[], documentIds: string[]) {
  // Read only the original unit, quantity and provenance. Never use a price calculated by the import preview.
  const normalized = normalizeMappedRowsForEstimateCreation(rows, {
    engine: 3, entry: "preview", marginMultiplier: 1, defaultTaxRateBp: 0, saleCoefficientFo: 1, saleCoefficientMo: 1,
  }, { detectStructure: true });
  const links = targets(items, (meta, item) => item.source_provider === "dpgf" &&
    (!meta.import_id || meta.import_id === source.id) ? toNonEmptyString(meta.mapped_row_id) : null);
  const old = items.filter(i => i.source_provider === "dpgf" && asRecord(i.source_metadata)?.import_id &&
    asRecord(i.source_metadata)?.import_id !== source.id);
  if (old.length) dossier.notes.push(old.length + " ligne(s) d’un autre import. Vérifiez l’indice de la DPGF.");
  for (const row of normalized.validLines) {
    const meta = row.sourceMetadata;
    const id = toNonEmptyString(asRecord(meta[IMPORT_ROW_PROVENANCE_KEY])?.source_document_id);
    const piece = id && documentIds.includes(id) ? id : undefined;
    const position = source.sheet_first_row && typeof meta.source_row_number === "number"
      ? "ligne " + (source.sheet_first_row + meta.source_row_number - 1) : "ligne " + row.rowIndex + " de l’import";
    const label = [source.filename, meta.sheet_name, position,
      row.sourcePage && "p. " + row.sourcePage].filter(Boolean).join(" · ");
    const qty = meta.dpgf_source_quantity;
    const status = row.pricingStatus;
    dossier.demands.push({ kind: "DPGF", title: row.title, source: label, targets: links.get(row.mappedRowId),
      importedRow: { source: source.id, revision: source.updated_at, row: row.mappedRowId },
      unit: toNonEmptyString(meta.dpgf_source_unit), quantity: typeof qty === "number" ? qty : null,
      treatment: status === "out_of_scope" ? "excluded" :
        status === "included" || status === "for_memory" || status === "not_applicable" ? status : undefined,
      access: { piece, page: row.sourcePage ?? undefined } });
  }
  const { validLines, validSections, ignoredRows, invalidLines } = normalized;
  dossier.checks.push("DPGF · " + validLines.length + " articles examinés sur " + rows.length + " lignes importées.");
  if (validSections.length || ignoredRows.length)
    dossier.coverage.excluded.push("DPGF · " + validSections.length + " rubriques et " + ignoredRows.length + " lignes hors articles");
  if (invalidLines.length) {
    dossier.notes.push(invalidLines.length + " ligne(s) DPGF illisibles ou non exploitables.");
    dossier.coverage.unread.push("DPGF · lignes d’import non exploitables · " + invalidLines.map(r => r.rowIndex).join(", "));
  }
  const missing = dossier.demands.filter(d => d.kind === "DPGF" && !d.treatment && (d.quantity == null || !d.unit)).length;
  if (missing) dossier.notes.push("DPGF · quantité ou unité absente pour " + missing + " article(s). Comparaison des quantités incomplète.");
  if (!normalized.validLines.length) dossier.notes.push("DPGF sans article exploitable. Impossible de vérifier son périmètre.");
  return validLines.length;
}

export type PlanProofs = Map<string, { label: string; pages: number[]; pageCount?: number | null }>;
export function reviewTable(dossier: Dossier, lines: ItemTableResponseLine[], proofs: PlanProofs, items: Item[], mapped: boolean,
  register?: { revision: number; stack_revision: number }) {
  const links = targets(items, meta => toNonEmptyString(asRecord(meta.takeoff_item_send)?.item_id));
  let retained = 0, pending = 0, unreadable = 0;
  for (const row of lines) {
    const targets = links.get(row.itemId);
    const comparison = itemComparison(row, { wholeAffaire: true });
    const readings = row.readings.filter(r => r.decision?.kind !== "set_aside");
    const entered = row.wholeEntry?.included || row.entry?.included;
    const manual = entered || readings.some(r => r.entry?.included);
    const page = manual ? null : itemProofPage(readings);
    const origin = page?.reading.answer && proofs.get(page.reading.answer.answerId);
    const access = { poste: row.itemId, ...(origin && page && { plan: page.reading.planKey, page: page.page, lecture: page.reading.answer?.jobId }) };
    const vertical = row.verticalPart;
    const current = !vertical?.active || vertical.status === "whole_entry" ||
      (vertical.status === "counted" && vertical.registerRevision === register?.revision &&
        vertical.stackRevision === register.stack_revision && !vertical.leftOut);
    const approved = entered || readings.every(r => {
      if (r.attempt || !r.answer || r.answer.unreadablePages.length || r.answer.uncertainty?.partial) return false;
      if (r.answer.anomalies.some(a => a === "rule_failed" || a === "rules_stale" || a === "unit_mismatch")) return false;
      const source = proofs.get(r.answer.answerId);
      if (!source) return false;
      const searched = new Set(r.answer.searchedPages);
      if (source.pages.length) {
        if (searched.size !== source.pages.length || !source.pages.every(p => searched.has(p))) return false;
      } else {
        // A whole-plan reading needs a known extent. Do not materialize 1..n for each answer.
        if (!source.pageCount || searched.size !== source.pageCount) return false;
        for (const p of searched) if (!Number.isInteger(p) || p < 1 || p > source.pageCount) return false;
      }
      const used = r.quantityDecision?.source === "verified_count" ? r.verifiedMarks?.pages ?? [] :
        r.answer.observations.filter(o => o.role === "contribution" && !o.row?.isExcluded).map(o => o.page);
      return (r.answer.outcome !== "measured" || used.length > 0) && used.every(p => p != null && searched.has(p));
    });
    const source = manual ? "Saisie manuelle · poste " + row.position :
      origin && page ? origin.label + " · p. " + page.page : "Poste " + row.position;
    if (row.reference && !mapped) dossier.demands.push({ title: row.label, kind: "DPGF", targets, uncertain: true,
      source: "Référence de la liste de métré, indice à confirmer · " + (row.reference.dpgfReference || "Poste " + row.position),
      quantity: row.reference.quantity, unit: row.expectedUnit, access: { poste: row.itemId } });
    if (row.decision === "set_aside") continue;
    // The table reports "none" without plan answers, even for an included whole-affaire entry.
    const whole = row.decision === "none" && row.coverage.answered === 0 && entered && row.retained?.source === "entered";
    if (!approved || !current || !row.retained || row.retained.partial || (!whole && !["accepted", "entered"].includes(row.decision))) {
      pending++;
      if (readings.some(r => r.answer?.unreadablePages.length || r.answer?.uncertainty?.planUnavailable)) unreadable++;
      continue;
    }
    const value = row.retained;
    retained++;
    dossier.demands.push({ kind: "Métré", title: row.label, targets, source, quantity: value.quantity, unit: value.unit, access });
    // The table's reference belongs to its original list, which can predate today's import.
    if (!mapped && row.reference && sameTakeoffDpgfUnit(value.unit, row.expectedUnit) &&
      Math.round(value.quantity * 1000) !== Math.round(row.reference.quantity * 1000) &&
      (manual || hasItemGapToExamine(row, comparison))) {
      const reading = !manual && comparison.gap ? "Lecture des plans · " + describeItemGapFigure(comparison.gap) : "";
      dossier.cards.push({ ...access, titre: "Écart avec la référence de la liste de métré · " + row.label, niveau: "controle",
        constat: [source, "Référence de la liste, indice à confirmer · " + figure(row.reference.quantity) + " " + row.expectedUnit,
          "Quantité retenue " + figure(value.quantity) + " " + value.unit, reading].filter(Boolean).join(" · ") });
    }
  }
  const ignored = lines.length - retained - pending;
  if (ignored) dossier.coverage.excluded.push("Métré · " + ignored + " poste(s) écartés manuellement");
  if (pending) dossier.coverage.unread.push("Métré · " + pending + " quantités en attente de validation");
  if (pending) dossier.notes.push(pending + " poste(s) de métré sans quantité complète validée sur les indices retenus" +
    (unreadable ? ", dont " + unreadable + " avec des pages illisibles" : "") + ".");
  if (!retained) dossier.notes.push("Aucun métré validé exploitable. Comparaison des quantités au devis impossible.");
  else dossier.checks.push(retained + " poste(s) de métré validés comparés au devis.");
}
