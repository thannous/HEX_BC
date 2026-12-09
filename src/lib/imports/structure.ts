import { readImportRowStructure } from "./payload";
import type { EstimateV3PricingStatus } from "@/lib/estimates/engine-v3";
import { IMPOSED_PU_MAPPING_TARGET } from "@/lib/mappings/target-fields";
import { parseAmountCents } from "@/lib/numeric-input/parsers";
import { stripAccents } from "@/lib/text/fold";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";

type JsonRecord = Record<string, unknown>;

export type ImportStructureLevel = 1 | 2;

export type ImportStructureDecision =
  | {
      rowIndex: number;
      kind: "section";
      level: ImportStructureLevel;
    }
  | {
      rowIndex: number;
      kind: "line" | "ignore";
      level: null;
    };

export type ImportStructureRow = {
  id: string;
  rowIndex: number;
  rawRow: JsonRecord;
  mappedRow: JsonRecord;
};

export type ImportStructureCandidate = {
  row_index: number;
  title: string;
  confidence: "high" | "medium";
  suggested_kind: "section" | "line";
  suggested_level: 1 | null;
  reasons: string[];
  sheet_name: string | null;
  source_row_number: number | null;
};

export type ImportStructurePreview = {
  candidates: ImportStructureCandidate[];
  footer_row_indexes: number[];
  summary: {
    total_rows: number;
    candidate_rows: number;
    high_confidence_candidates: number;
    medium_confidence_candidates: number;
    // Ordinary rows created at 0 €: no positive PU or total, and no « PU de vente imposé HT » column.
    zero_price_rows: number;
    // Ordinary rows created « Non chiffrée »: the « PU de vente imposé HT » column is mapped and gives them no PU.
    not_priced_rows: number;
    ignored_footer_rows: number;
    footer_start_row_index: number | null;
  };
};

export type ResolvedImportStructure = {
  preview: ImportStructurePreview;
  decisionsByRowIndex: Map<number, ImportStructureDecision>;
  footerRowIndexes: Set<number>;
};

const FOOTER_TITLE_PATTERN = /^(?:sous[- ]?total|total(?:\s+(?:h\.?t\.?|t\.?t\.?c\.?|general))?|totaux)\b/i;
const LEGAL_FOOTER_TITLE_PATTERN =
  /^(?:conditions?\s+(?:generales?|particulieres?|de\s+validite)|mentions?\s+legales?|validite\s+(?:de\s+)?(?:l['’])?offre|offre\s+valable|(?:les|nos)\s+prix\s+(?:sont|restent)|toute\s+commande|bon\s+pour\s+accord)\b/i;
/** Cell texts read as an empty value once the caller has normalised them. */
export const EMPTY_CELL_SENTINELS = new Set(["", "-", "--", "—", "–", "pm", "p.m.", "n/a", "na"]);

function asText(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  return "";
}

function normalizeToken(value: unknown) {
  return stripAccents(asText(value).toLowerCase()).replace(/\s+/g, " ").trim();
}

function isEmptyLike(value: unknown) {
  return EMPTY_CELL_SENTINELS.has(normalizeToken(value));
}

function parseNumericValue(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;

  const raw = value.trim().replace(/[\s\u00A0]/g, "").replace(/[^0-9,.\-]/g, "");
  if (!raw) return null;

  const lastComma = raw.lastIndexOf(",");
  const lastDot = raw.lastIndexOf(".");
  let normalized = raw;

  if (lastComma >= 0 && lastDot >= 0) {
    const decimalIndex = Math.max(lastComma, lastDot);
    const digits = raw.replace(/[,.]/g, "");
    const decimalLength = raw.length - decimalIndex - 1;
    normalized =
      decimalLength > 0
        ? `${digits.slice(0, digits.length - decimalLength)}.${digits.slice(-decimalLength)}`
        : digits;
  } else if (lastComma >= 0) {
    normalized = (raw.match(/,/g) ?? []).length > 1 ? raw.replace(/,/g, "") : raw.replace(",", ".");
  } else if ((raw.match(/\./g) ?? []).length > 1) {
    normalized = raw.replace(/\./g, "");
  }

  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * A row priced by the file: a positive PU or total, or a « PU de vente imposé HT » read as the normalisation reads it.
 * Shared by the heading detection and the price summary: a priced row is never proposed as a section.
 */
function hasUsablePrice(mappedRow: JsonRecord) {
  const unitPrice = parseNumericValue(mappedRow.unit_price_ht);
  const total = parseNumericValue(mappedRow.total_ht);
  return (unitPrice !== null && unitPrice > 0) || (total !== null && total > 0) ||
    readImposedPuField(mappedRow[IMPOSED_PU_MAPPING_TARGET]).status === "value";
}

export type ImposedPuField =
  | { status: "missing" }
  | { status: "zero" }
  | { status: "reserve"; text: string }
  | { status: "mention"; pricingStatus: EstimateV3PricingStatus }
  | { status: "invalid" }
  | { status: "value"; cents: number };

// The whole word « réserve » or « sous réserve », then the end, a blank or a punctuation mark: never « Réservoir ».
export const RESERVE_MENTION = /^(?:sous\s+)?r[ée]serve(?=$|[\s\p{P}])/iu;
// The imposed PU column (integer cents of the estimate_items_imposed_pu_check, an int4).
const IMPOSED_PU_MAX_CENTS = 2_147_483_647;

function isMissingCell(value: unknown) {
  if (value === null || value === undefined) return true;
  if (typeof value !== "string") return false;
  return EMPTY_CELL_SENTINELS.has(value.trim().toLowerCase());
}

/**
 * « PU de vente imposé HT », one cell: an amount in euros (two decimals at most in text, a spreadsheet number read to
 * the cent, D11), « Réserve », a status mention of the unit referential (Inclus, PM, HL, SO, NC), or empty. A PU at 0
 * is read as empty: never a line priced at 0 €.
 */
export function readImposedPuField(value: unknown): ImposedPuField {
  // Mentions first: « PM » in a price column is « Pour mémoire » here, not the empty cell of the numeric columns.
  if (typeof value === "string") {
    const text = value.trim();
    if (RESERVE_MENTION.test(text)) return { status: "reserve", text };
    const mention = normalizeMeasurementUnit(text);
    if (mention.pricingStatus && mention.unitCode === null) {
      return { status: "mention", pricingStatus: mention.pricingStatus };
    }
  }
  if (isMissingCell(value)) return { status: "missing" };
  const cents = parseAmountCents(value);
  if (cents === null || cents < 0 || cents > IMPOSED_PU_MAX_CENTS) return { status: "invalid" };
  return cents === 0 ? { status: "zero" } : { status: "value", cents };
}

/**
 * What an ordinary row's price makes of its line, as the import's normalisation for engine 3 decides it. With « PU de
 * vente imposé HT » mapped, its PU prices the line, a status (of the unit or the cell) stays that status, an unreadable
 * PU is refused by name in the detailed preview, and without a PU (empty, 0 or « Réserve ») the line is « Non chiffrée »,
 * never at 0 €. Without that column, a row with no positive PU or total is at 0 €. The column is mapped when one row
 * carries it (a row whose cell the file lacks does not).
 */
function linePriceOf(mappedRow: JsonRecord, imposedPuColumn: boolean): "priced" | "zero" | "not_priced" | "other" {
  if (!imposedPuColumn) return hasUsablePrice(mappedRow) ? "priced" : "zero";
  const imposed = readImposedPuField(mappedRow[IMPOSED_PU_MAPPING_TARGET]);
  if (imposed.status === "reserve") return "not_priced";
  const unit = asText(mappedRow.unit);
  if (unit && normalizeMeasurementUnit(unit).pricingStatus) return "other";
  if (imposed.status === "value") return "priced";
  if (imposed.status === "mention" || imposed.status === "invalid") return "other";
  return "not_priced";
}

const SUBTOTAL_TITLE_PATTERN = /^sous[- ]?total\b/i;

/** An estimate line row: a positive quantity (a VAT or TTC amount of a priced footer has none). */
function hasLineQuantity(mappedRow: JsonRecord) {
  const quantity = parseNumericValue(mappedRow.quantity);
  return quantity !== null && quantity > 0;
}

/** A row's title: its designation, else its reference (or HEX code). */
export function resolveImportRowTitle(mappedRow: JsonRecord) {
  return asText(mappedRow.designation) || asText(mappedRow.reference ?? mappedRow.hex_code);
}

export function isFooterTitle(title: string) {
  return [FOOTER_TITLE_PATTERN, LEGAL_FOOTER_TITLE_PATTERN].some((pattern) =>
    pattern.test(stripAccents(title))
  );
}

function isDesignationBold(row: ImportStructureRow, title: string) {
  const structure = readImportRowStructure(row.rawRow);
  if (!structure) return false;

  return structure.bold_columns.some(
    (column) => normalizeToken(row.rawRow[column]) === normalizeToken(title)
  );
}

function isDesignationMerged(row: ImportStructureRow, title: string) {
  const structure = readImportRowStructure(row.rawRow);
  if (!structure) return false;

  return structure.merged_columns.some(
    (column) => normalizeToken(row.rawRow[column]) === normalizeToken(title)
  );
}

function buildCandidate(row: ImportStructureRow): ImportStructureCandidate | null {
  const title = resolveImportRowTitle(row.mappedRow);
  if (!title || hasUsablePrice(row.mappedRow)) return null;

  const structure = readImportRowStructure(row.rawRow);
  const designationIsBold = isDesignationBold(row, title);
  const designationIsMerged = isDesignationMerged(row, title);
  const semanticTitleShape =
    isEmptyLike(row.mappedRow.quantity) && isEmptyLike(row.mappedRow.unit);

  if (!designationIsBold && !semanticTitleShape) return null;

  const reasons = ["no_price"];
  if (designationIsBold) reasons.unshift("bold_designation");
  if (designationIsMerged) reasons.push("merged_designation");
  if (semanticTitleShape) reasons.push("semantic_title_shape");
  if (structure?.outline_level) reasons.push("outline_level");

  return {
    row_index: row.rowIndex,
    title,
    confidence: designationIsBold ? "high" : "medium",
    suggested_kind: designationIsBold ? "section" : "line",
    suggested_level: designationIsBold ? 1 : null,
    reasons,
    sheet_name: structure?.sheet_name ?? null,
    source_row_number: structure?.source_row_number ?? null,
  };
}

export function analyzeImportStructure(rows: ImportStructureRow[]): ImportStructurePreview {
  const sortedRows = [...rows].sort((left, right) => left.rowIndex - right.rowIndex);
  const candidates: ImportStructureCandidate[] = [];
  const footerRowIndexes: number[] = [];
  let footerStarted = false;
  let footerStartRowIndex: number | null = null;
  let zeroPriceRows = 0;
  let notPricedRows = 0;
  const imposedPuColumn = rows.some((row) => Object.hasOwn(row.mappedRow, IMPOSED_PU_MAPPING_TARGET));
  // Lot 2, sous-lot 2.8: an OPTIMA lot carries a « Sous-total » after each sub-lot (sometimes followed by
  // the lot's own « Sous-total »), then the heading of the next one. Such a « Sous-total » (next titled row:
  // a heading without quantity, or another such « Sous-total »; a line with a quantity further on) is ignored
  // alone and the lines after it are kept. Any other total or legal row, a « Sous-total » followed by priced
  // options, or the last « Sous-total » block still starts the footer.
  const titledRows = sortedRows.filter((row) => resolveImportRowTitle(row.mappedRow));
  const lastQuantityRowIndex = titledRows.reduce((last, row) =>
    !isFooterTitle(resolveImportRowTitle(row.mappedRow)) && hasLineQuantity(row.mappedRow) ? row.rowIndex : last,
  Number.NEGATIVE_INFINITY);
  const isSubtotalRow = (row: ImportStructureRow) => SUBTOTAL_TITLE_PATTERN.test(stripAccents(resolveImportRowTitle(row.mappedRow)));
  const intermediateSubtotalRowIndexes = new Set<number>();
  for (let index = titledRows.length - 1; index >= 0; index -= 1) {
    const row = titledRows[index]!;
    const next = titledRows[index + 1];
    if (!next || !isSubtotalRow(row) || row.rowIndex >= lastQuantityRowIndex) continue;
    const nextIsHeading = !isFooterTitle(resolveImportRowTitle(next.mappedRow)) && !hasLineQuantity(next.mappedRow);
    if (nextIsHeading || intermediateSubtotalRowIndexes.has(next.rowIndex)) intermediateSubtotalRowIndexes.add(row.rowIndex);
  }

  for (const row of sortedRows) {
    const title = resolveImportRowTitle(row.mappedRow);
    const isFooterRow = Boolean(title) && isFooterTitle(title);
    const isIntermediateSubtotal = intermediateSubtotalRowIndexes.has(row.rowIndex);
    if (!footerStarted && isFooterRow && !isIntermediateSubtotal) {
      footerStarted = true;
      footerStartRowIndex = row.rowIndex;
    }

    if (footerStarted || isIntermediateSubtotal) {
      footerRowIndexes.push(row.rowIndex);
      continue;
    }

    const candidate = buildCandidate(row);
    if (candidate) candidates.push(candidate);

    const defaultsToSection = candidate?.suggested_kind === "section";
    if (title && !defaultsToSection) {
      const price = linePriceOf(row.mappedRow, imposedPuColumn);
      if (price === "zero") zeroPriceRows += 1;
      else if (price === "not_priced") notPricedRows += 1;
    }
  }

  return {
    candidates,
    footer_row_indexes: footerRowIndexes,
    summary: {
      total_rows: rows.length,
      candidate_rows: candidates.length,
      high_confidence_candidates: candidates.filter(
        (candidate) => candidate.confidence === "high"
      ).length,
      medium_confidence_candidates: candidates.filter(
        (candidate) => candidate.confidence === "medium"
      ).length,
      zero_price_rows: zeroPriceRows,
      not_priced_rows: notPricedRows,
      ignored_footer_rows: footerRowIndexes.length,
      footer_start_row_index: footerStartRowIndex,
    },
  };
}

export function resolveImportStructure(
  rows: ImportStructureRow[],
  decisions: ImportStructureDecision[] = []
): ResolvedImportStructure {
  const preview = analyzeImportStructure(rows);
  const candidatesByRowIndex = new Map(
    preview.candidates.map((candidate) => [candidate.row_index, candidate])
  );
  const explicitDecisions = new Map<number, ImportStructureDecision>();

  for (const decision of decisions) {
    if (explicitDecisions.has(decision.rowIndex)) {
      throw new Error(`La ligne ${decision.rowIndex + 1} possède plusieurs décisions de structure.`);
    }
    if (!candidatesByRowIndex.has(decision.rowIndex)) {
      throw new Error(`La ligne ${decision.rowIndex + 1} n'est pas un titre révisable.`);
    }
    if (decision.kind === "section" && decision.level !== 1 && decision.level !== 2) {
      throw new Error(`Un niveau 1 ou 2 est requis pour la ligne ${decision.rowIndex + 1}.`);
    }
    if (decision.kind !== "section" && decision.level !== null) {
      throw new Error("Le niveau doit être vide pour une ligne non-section.");
    }
    explicitDecisions.set(decision.rowIndex, decision);
  }

  const decisionsByRowIndex = new Map<number, ImportStructureDecision>();
  let hasLevelOneSection = false;

  for (const candidate of preview.candidates) {
    const decision =
      explicitDecisions.get(candidate.row_index) ??
      (candidate.suggested_kind === "section"
        ? { rowIndex: candidate.row_index, kind: "section" as const, level: 1 as const }
        : { rowIndex: candidate.row_index, kind: "line" as const, level: null });

    if (decision.kind === "section" && decision.level === 2 && !hasLevelOneSection) {
      throw new Error(
        `La section de niveau 2 « ${candidate.title} » doit suivre une section de niveau 1.`
      );
    }

    if (decision.kind === "section" && decision.level === 1) {
      hasLevelOneSection = true;
    }

    decisionsByRowIndex.set(candidate.row_index, decision);
  }

  return {
    preview,
    decisionsByRowIndex,
    footerRowIndexes: new Set(preview.footer_row_indexes),
  };
}
