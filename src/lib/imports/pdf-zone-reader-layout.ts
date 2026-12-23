// Visual line assembly from OpenTakeoff v1.0.16 (AGPL-3.0), textlines.ts.
// This blob (40809ac2b69490ced8f9fef052ae4cf1ebb3282e) was also published under
// Apache-2.0 at 84c7f48e458f6cd74f694e3a970dd011c73a8f2e. The adaptation uses that grant.
// Copyright 2026 Kentucky AI and the OpenTakeoff contributors.
// MergeOne changes: retain positions and confidence, and isolate DPGF columns.

import { foldWords } from "@/lib/text/fold";

import { dpgfColumnRole, type DpgfColumnRole } from "./dpgf-column-role";
import { supplierPdfColumn, type SupplierPdfColumn } from "./supplier-pdf-columns";

export type PdfZoneTableKind = "dpgf" | "supplier-prices";

const supplierRoles: Record<SupplierPdfColumn, DpgfColumnRole> = {
  reference: "other", designation: "description", unit: "unit", price: "unit-price", currency: "other", date: "other",
};

export type ZoneToken = {
  str: string;
  x: number;
  y: number;
  h: number;
  w: number;
  ang?: number;
  confidence?: number;
  clipped?: boolean;
};

export type DpgfZoneUncertainty = {
  row: number;
  column: number;
  reason: "boundary" | "low-confidence" | "invalid-value";
  text: string;
};

type VisualLine = { y: number; height: number; tokens: ZoneToken[] };
type Span = { left: number; right: number };
type Column = Span & { text: string; role: DpgfColumnRole; min: number; max: number };
const MAX_TILT_DEG = 12;
const LINE_TOL = 0.6;

function visualLines(tokens: readonly ZoneToken[]): VisualLine[] {
  const kept = tokens.filter((token) => {
    const angle = (((token.ang ?? 0) % 360) + 360) % 360;
    return token.str.trim() && Math.min(angle, 360 - angle) <= MAX_TILT_DEG;
  }).sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: { sum: number; minH: number; tokens: ZoneToken[] }[] = [];
  for (const token of kept) {
    const row = rows.at(-1);
    if (row && Math.abs(token.y - row.sum / row.tokens.length) <= LINE_TOL * Math.min(row.minH, token.h)) {
      row.sum += token.y;
      row.minH = Math.min(row.minH, token.h);
      row.tokens.push(token);
    } else {
      rows.push({ sum: token.y, minH: token.h, tokens: [token] });
    }
  }
  return rows.map(({ sum, minH, tokens: unordered }) => {
    const ordered: ZoneToken[] = [];
    for (const token of unordered.sort((a, b) => a.x - b.x)) {
      if (!ordered.some((first) => first.str === token.str && token.x < first.x + first.w)) ordered.push(token);
    }
    return { y: sum / unordered.length, height: minH, tokens: ordered };
  });
}

const cleaned = (s: string) => s.replace(/[\u00a0\u202f\t\r\n ]+/g, " ").trim();
function headerSpans(line: VisualLine, kind: PdfZoneTableKind): Array<Span & { text: string; role: DpgfColumnRole }> {
  const spans: Array<Span & { text: string }> = [];
  for (const { str, x, w } of line.tokens) {
    const previous = spans.at(-1);
    if (previous && x - previous.right <= line.height * 0.9) {
      previous.text = cleaned(`${previous.text} ${str}`);
      previous.right = Math.max(previous.right, x + w);
    } else {
      spans.push({ left: x, right: x + w, text: cleaned(str) });
    }
  }
  return spans.map((span) => {
    if (kind === "dpgf") return { ...span, role: dpgfColumnRole(span.text) };
    const column = supplierPdfColumn(span.text);
    return { ...span, role: column ? supplierRoles[column] : "other" };
  });
}

/**
 * A DPGF prints a quantity or a price in several columns: the designer's quantity beside the bidder's (« Q »,
 * « Q. Ent »), a unit price per nature (« PU fourniture », « PU pose »). Each keeps its own heading as its import field
 * and is read as a number. The designation and the unit stay one column each, two columns under one heading (whatever
 * its case, accents and punctuation) could not be told apart at import, and a supplier tariff has one price.
 */
function repeatsRole(spans: ReturnType<typeof headerSpans>, kind: PdfZoneTableKind) {
  const headings = new Map<DpgfColumnRole, Set<string>>();
  for (const { role, text } of spans) {
    if (role === "other") continue;
    const seen = headings.get(role) ?? new Set<string>();
    const heading = foldWords(text);
    if (seen.size && (kind !== "dpgf" || role === "description" || role === "unit" || seen.has(heading))) return true;
    headings.set(role, seen.add(heading));
  }
  return false;
}

function findColumns(lines: VisualLine[], range: Span, kind: PdfZoneTableKind) {
  const numericHeader = kind === "dpgf" ? "quantity" : "unit-price";
  for (const [index, line] of lines.slice(0, 12).entries()) {
    const spans = headerSpans(line, kind);
    const roles = spans.map(({ role }) => role);
    if (!roles.includes("description") || !roles.includes(numericHeader) || repeatsRole(spans, kind)) continue;
    if (spans.length < 2 || spans.length > 64) continue;
    const separators = spans.slice(0, -1).map((span, i) => {
      const next = spans[i + 1];
      const midpoint = (span.right + next.left) / 2;
      if (kind !== "supplier-prices" || span.role !== "description" || (next.role !== "unit" && next.role !== "unit-price")) {
        return midpoint;
      }
      // A designation can extend up to the next value. Leave room for prices right-aligned below their heading.
      let separator = Math.max(midpoint, next.left - line.height);
      for (const body of lines.slice(index + 1)) {
        for (const token of body.tokens) {
          if (token.x < midpoint || token.x >= separator || token.x + token.w < next.left - 1.5 * body.height) continue;
          const plausible = next.role === "unit" ? UNIT.test(token.str.trim()) : NUMBER.test(token.str.replace(MONEY, "").trim());
          if (plausible) separator = token.x;
        }
      }
      return separator;
    });
    const columns = spans.map((span, i): Column => ({ ...span,
      min: separators[i - 1] ?? range.left,
      max: separators[i] ?? range.right,
    }));
    return { index, columns };
  }
  return null;
}

const isNumeric = (column: Column) => column.role === "quantity" || column.role === "unit-price" || column.role === "total";
const NUMBER = /^(?:[-+−] ?)?(?:\d+|\d{1,3}(?:[ .]\d{3})+)(?:[,.]\d+)?$/u;
const MONEY = /^(?:€|EUR)\s*|\s*(?:€|EUR|HT|TTC)$/giu;
const UNIT = /^(?:u|un|unité|unités|pce|pc|pièce|ml|m\s*l|m|m[²³23]|cm[²³23]?|mm[²³23]?|kg|g|t|h|j|jour|l|cl|dl|lot|f|fft|forfait|ens|ensemble|%)$/iu;

function cellIssue(text: string, column: Column, tokens: ZoneToken[], height: number): DpgfZoneUncertainty["reason"] | undefined {
  if (!text) return undefined;
  if (isNumeric(column) || column.role === "unit") {
    const nearHeader = tokens.some(({ x, w }) => x + w >= column.left - 1.5 * height && x <= column.right + 1.5 * height);
    if (!nearHeader) return "boundary";
    if (column.role === "quantity" && !NUMBER.test(text)) return "invalid-value";
    if ((column.role === "unit-price" || column.role === "total") && !NUMBER.test(text.replace(MONEY, "").trim())) {
      return "invalid-value";
    }
    if (column.role === "unit" && !UNIT.test(text.replace(/\.$/, ""))) return "invalid-value";
  }
  if (tokens.some(({ confidence }) => confidence !== undefined && confidence < (isNumeric(column) ? 0.93 : 0.85))) {
    return "low-confidence";
  }
}

/** Cells only use their own physical column. Ambiguous fragments are reported separately from the cell value. */
export function readDpgfZoneTable(tokens: readonly ZoneToken[], range: Span, kind: PdfZoneTableKind = "dpgf") {
  const lines = visualLines(tokens);
  const header = findColumns(lines, range, kind);
  if (!header) return null;
  const { columns, index } = header;
  const headers = columns.map(({ text }) => text);
  const descriptionIndex = columns.findIndex(({ role }) => role === "description");
  const rows: string[][] = [];
  const uncertainCells: DpgfZoneUncertainty[] = [];
  let hasTabularRow = false;
  for (const line of lines.slice(index + 1)) {
    if (line.y - lines[index].y <= 0.8 * line.height) continue;
    const cells = columns.map(() => [] as ZoneToken[]);
    const uncertainty: DpgfZoneUncertainty[] = [];
    for (const token of line.tokens) {
      const center = token.x + token.w / 2;
      const column = columns.findIndex(({ min, max }) => center >= min && center < max);
      if (column < 0) continue;
      const { min, max } = columns[column];
      const slack = isNumeric(columns[column]) ? 0 : 0.15 * token.h;
      if (token.clipped || token.x < min - slack || token.x + token.w > max + slack) {
        uncertainty.push({ row: rows.length, column, reason: "boundary", text: cleaned(token.str) });
      } else {
        cells[column].push(token);
      }
    }
    const row = cells.map((cell, column) => {
      const text = cleaned(cell.map(({ str }) => str).join(" "));
      const issue = cellIssue(text, columns[column], cell, line.height);
      if (issue) uncertainty.push({ row: rows.length, column, reason: issue, text });
      if (uncertainty.some((warning) => warning.column === column && warning.reason === "boundary")) return "";
      // A printed currency/code in a quantity column never enters the import as a quantity.
      if (columns[column].role === "quantity" && issue === "invalid-value") return "";
      return text;
    });
    if (row.every((text) => !text) && !uncertainty.length) continue;
    if (row[descriptionIndex] && row.some((value, i) => i !== descriptionIndex && value)) hasTabularRow = true;
    rows.push(row);
    uncertainCells.push(...uncertainty);
  }
  return hasTabularRow ? { headers, rows, ...(uncertainCells.length ? { uncertainCells } : {}) } : null;
}
