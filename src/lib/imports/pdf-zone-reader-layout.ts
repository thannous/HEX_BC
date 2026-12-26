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
    const separate = kind === "dpgf" && previous && dpgfColumnRole(previous.text) === "unit" && dpgfColumnRole(str) === "quantity";
    if (previous && !separate && x - previous.right <= line.height * 0.9) {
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
const MINUS = /^[-−–—]$/u;
const ENDS_WITH_MINUS = /[\d\s€|][-−–—]\s*$/u;
const MONEY = /^(?:€|EUR)\s*|\s*(?:€|EUR|HT|TTC)$/giu;
const UNIT = /^(?:u|un|unité|unités|pce|pc|pièce|ml|m\s*l|m|m[²³23]|cm[²³23]?|mm[²³23]?|kg|g|t|h|j|jour|l|cl|dl|lot|f|fft|forfait|ens|ensemble|%)$/iu;

/**
 * Columns are split halfway between their headings: a quantity right-aligned under a left-aligned heading falls in the price
 * column. It ends before the price's heading begins. Fragments further apart than a thousands space are separate numbers.
 */
function holdsStrayNumber(column: Column, previous: Column | undefined, tokens: ZoneToken[], height: number) {
  const mayComeFromPrevious = previous && previous.role !== "description" && previous.role !== "unit";
  const numbers: Span[] = [];
  for (const { str, x, w, h } of tokens) {
    if (!/\d/u.test(str)) continue;
    const last = numbers.at(-1);
    if (last && x - last.right <= 0.35 * h) last.right = Math.max(last.right, x + w);
    else numbers.push({ left: x, right: x + w });
  }
  return numbers.some(({ left, right }) => (mayComeFromPrevious && right < column.left) || left > column.right + 1.5 * height);
}

function cellIssue(text: string, column: Column, previous: Column | undefined, tokens: ZoneToken[], height: number): DpgfZoneUncertainty["reason"] | undefined {
  if (!text) return undefined;
  if (isNumeric(column) || column.role === "unit") {
    const nearHeader = tokens.some(({ x, w }) => x + w >= column.left - 1.5 * height && x <= column.right + 1.5 * height);
    if (!nearHeader || (isNumeric(column) && holdsStrayNumber(column, previous, tokens, height))) return "boundary";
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
function numericBands(columns: Column[], lines: VisualLine[]) {
  const unit = columns.findIndex(column => column.role === "unit");
  const tail = columns.slice(unit);
  if (unit < 1 || tail.length < 3 || !tail.slice(1).every(isNumeric)) return null;
  // Only complete rows, anchored by an explicit unit. A missing amount or a split
  // number must not move its neighbours on that row or establish a separator.
  const rows: ZoneToken[][] = [];
  let precedingRight = columns[unit - 1].right;
  for (const line of lines) {
    const tokens = line.tokens.slice(-tail.length);
    if (line.tokens.length <= tail.length || !UNIT.test(tokens[0].str.trim())) continue;
    if (tokens.some((token, i) => token.clipped || (token.confidence ?? 1) < 0.93 ||
      (i > 0 && (!NUMBER.test(token.str.trim()) || token.x - tokens[i - 1].x - tokens[i - 1].w <= line.height * (i === 1 ? 0.35 : 0.9))))) continue;
    const preceding = line.tokens[line.tokens.length - tail.length - 1];
    precedingRight = Math.max(precedingRight, preceding.x + preceding.w);
    rows.push(tokens);
  }
  if (rows.length < 2) return null;
  const bands = tail.map(() => ({ left: Infinity, right: -Infinity }));
  for (const tokens of rows) tokens.forEach(({ x, w }, i) => {
    bands[i].left = Math.min(bands[i].left, x);
    bands[i].right = Math.max(bands[i].right, x + w);
  });
  // A separator must fit between the printed headings AND between the numbers.
  const aligned = columns.map(column => ({ ...column }));
  // A right-aligned designation heading can push the initial midpoint past a left-aligned unit.
  // Move it only where both headings and every complete row leave a gap.
  if (bands[0].left < tail[0].min) {
    if (columns[unit - 1].role !== "description" || precedingRight >= bands[0].left) return null;
    aligned[unit - 1].max = aligned[unit].min = (precedingRight + bands[0].left) / 2;
  }
  for (let i = 1; i < bands.length; i++) {
    const left = Math.max(bands[i - 1].right, tail[i - 1].right);
    const right = Math.min(bands[i].left, tail[i].left);
    if (left >= right) return null;
    aligned[unit + i - 1].max = aligned[unit + i].min = (left + right) / 2;
  }
  for (const [i, band] of bands.entries()) Object.assign(aligned[unit + i], band);
  return aligned;
}

export function readDpgfZoneTable(tokens: readonly ZoneToken[], range: Span, kind: PdfZoneTableKind = "dpgf") {
  const lines = visualLines(tokens);
  const header = findColumns(lines, range, kind);
  if (!header) return null;
  const { columns: original, index } = header;
  const columns = kind === "dpgf" ? numericBands(original, lines.slice(index + 1)) ?? original : original;
  const headers = original.map(({ text }) => text);
  const descriptionIndex = original.findIndex(({ role }) => role === "description");
  const rows: string[][] = [];
  const uncertainCells: DpgfZoneUncertainty[] = [];
  let hasTabularRow = false;
  for (const line of lines.slice(index + 1)) {
    if (line.y - lines[index].y <= 0.8 * line.height) continue;
    const cells = columns.map(() => [] as ZoneToken[]);
    const uncertainty: DpgfZoneUncertainty[] = [];
    const columnOf = ({ x, w }: ZoneToken) => columns.findIndex(({ min, max }) => x + w / 2 >= min && x + w / 2 < max);
    for (const [index, token] of line.tokens.entries()) {
      const column = columnOf(token);
      if (column < 0) continue;
      // A dash alone between two columns is the minus a spreadsheet prints at the left edge of the amount's cell, or the
      // empty cell before it. The sign of the amount is unknown.
      const next = line.tokens[index + 1];
      const signed = next && /\d/u.test(next.str) ? columnOf(next) : -1;
      const alone = MINUS.test(token.str.trim());
      const before = alone && signed === column && column > 0 && token.x + token.w < columns[column].left && !cells[column - 1].length;
      const short = isNumeric(columns[column]) || columns[column].role === "unit";
      const after = signed > column && (alone ? token.x > columns[column].right || (short && cells[column].length > 0)
        : short && ENDS_WITH_MINUS.test(token.str));
      if ((before || after) && isNumeric(columns[signed])) {
        uncertainty.push({ row: rows.length, column: signed, reason: "boundary", text: cleaned(`- ${next.str}`) });
        if (alone && cells[column].length) continue;
      }
      const { min, max } = columns[column];
      const slack = isNumeric(columns[column]) ? 0 : 0.15 * token.h;
      if (token.clipped || token.x < min - slack || token.x + token.w > max + slack) {
        uncertainty.push({ row: rows.length, column, reason: "boundary", text: cleaned(token.str) });
      } else {
        cells[column].push(token);
      }
    }
    // An incomplete row may align its only price differently. The new separator alone
    // cannot move a number into a different field outside the observed band.
    if (columns !== original && cells.some((cell, i) => isNumeric(columns[i]) && !cell.length)) {
      cells.forEach((cell, i) => {
        if (!isNumeric(columns[i])) return;
        for (const { str, x, w } of cell) {
          if (!/\d/u.test(str) || (x < columns[i].right && x + w > columns[i].left)) continue;
          if (x < original[i].min || x + w > original[i].max) {
            uncertainty.push({ row: rows.length, column: i, reason: "boundary", text: cleaned(str) });
          }
        }
      });
    }
    const row = cells.map((cell, column) => {
      const text = cleaned(cell.map(({ str }) => str).join(" "));
      const issue = cellIssue(text, columns[column], columns[column - 1], cell, line.height);
      if (issue) uncertainty.push({ row: rows.length, column, reason: issue, text });
      if (uncertainty.some((warning) => warning.column === column && warning.reason === "boundary")) return "";
      // A printed currency/code in a quantity column never enters the import as a quantity.
      if (columns[column].role === "quantity" && issue === "invalid-value") return "";
      return text;
    });
    // Without conclusive bands, a number joined to the unit may be the quantity.
    // Do not silently import its neighbour (the price) as a quantity.
    if (kind === "dpgf") {
      const unit = columns.findIndex(column => column.role === "unit");
      if (unit >= 0 && columns[unit + 1]?.role === "quantity" && /\s\d/u.test(row[unit]) && row[unit + 1]) {
        uncertainty.push({ row: rows.length, column: unit + 1, reason: "boundary", text: row[unit + 1] });
        row[unit + 1] = "";
      }
    }
    if (row.every((text) => !text) && !uncertainty.length) continue;
    if (row[descriptionIndex] && row.some((value, i) => i !== descriptionIndex && value)) hasTabularRow = true;
    rows.push(row);
    uncertainCells.push(...uncertainty);
  }
  return hasTabularRow ? { headers, rows, ...(uncertainCells.length ? { uncertainCells } : {}) } : null;
}
