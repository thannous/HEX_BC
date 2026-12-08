/**
 * A door schedule (nomenclature des portes) and its hardware sets (ensembles de quincaillerie), read from a CSV or
 * Excel file or from cells typed or pasted in a text field, then reconciled with the openings marked on the plan.
 * Nothing is sent to the server. A file is untrusted: its size, its sheets, its rows and its columns are bounded before
 * any cell is read.
 */
import { neutralizeCsvFormulaCell } from "@/lib/csv-security";
import { foldWords } from "@/lib/text/fold";

import { itemTemplateCsvSeparator, parseItemTemplateCsv } from "./item-template-file-read";

export const DOOR_TABLE_FILE_MAX_BYTES = 5 * 1024 * 1024;
/** Rows read in a table: far more than the doors of a building or the lines of its hardware sets. */
export const DOOR_TABLE_MAX_ROWS = 5_000;
const MAX_COLUMNS = 60;
const MAX_SHEETS = 20;
/** Rows searched for the headings: a title block or a legend often sits above them. */
const HEADING_ROWS = 30;
const TEXT_EXTENSIONS = new Set(["csv", "tsv", "txt"]);
const WORKBOOK_EXTENSIONS = new Set(["xlsx", "xlsm", "xls"]);

/** What the file picker offers: the iPad's picker needs the types as well as the extensions. */
export const DOOR_TABLE_FILE_ACCEPT = [
  ".csv", ".tsv", ".txt", ".xlsx", ".xlsm", ".xls",
  "text/csv", "text/tab-separated-values", "text/plain",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.ms-excel",
].join(",");

const REFUSALS = {
  heavy: "Le fichier dépasse 5 Mo.",
  kind: "Choisissez un fichier CSV ou Excel (.csv, .tsv, .xlsx, .xls).",
  unreadable: "Le classeur est illisible. Enregistrez-le de nouveau en .xlsx ou en .csv.",
  large: "Le tableau dépasse 5 000 lignes. Scindez-le avant de l’importer.",
  empty: "Le fichier ne contient aucune ligne.",
};

export type DoorTableKind = "schedule" | "hardware";
/** A line of the door schedule. `row` is its spreadsheet row (or text line); `quantity` is null when none is given. */
export type DoorScheduleEntry = { mark: string; leaves: 1 | 2; hardware: string; quantity: number | null; row: number };
/** A line of a hardware set: what one opening takes, plus what each of its leaves takes. */
export type HardwareSetEntry = { set: string; part: string; perOpening: number; perLeaf: number; row: number };
export type DoorTableIssue = { row: number; message: string };
type Reading<T> = {
  entries: T[];
  /** The lines left out, and why. */
  issues: DoorTableIssue[];
  /** Spreadsheet row of the recognised headings; null when the columns are read in their default order. */
  headerRow: number | null;
};
export type DoorScheduleReading = Reading<DoorScheduleEntry> & { hasQuantity: boolean };
export type HardwareSetReading = Reading<HardwareSetEntry>;
export type DoorTable =
  | { kind: "schedule"; reading: DoorScheduleReading }
  | { kind: "hardware"; reading: HardwareSetReading };
export type DoorTableFile = DoorTable & { sheet: string | null };
type Matrix = readonly (readonly string[])[];

/**
 * Headings, matched on their folded words, in order: a column goes to the first rule it meets, and a field takes the
 * first column its rule meets. « Nombre de vantaux » is thus the leaves before « nombre » can make it a quantity, and
 * « Code quincaillerie » a hardware set before « code » can make it a door mark.
 */
const SCHEDULE_RULES = [
  ["leaves", /\b(?:vantail|vantaux|vtx|battants?|leaf|leaves)\b/],
  ["hardware", /\b(?:quincaillerie|ensembles?|garnitures?|ferrage|hardware|set)\b/],
  ["quantity", /^(?:quantite|qte|qt|qty|quantity|nombre|nbre|nb)\b/],
  ["mark", /\b(?:reperes?|rep|marque|mark|numero|num|no|n|ref|reference|code|id|identifiant)\b/],
  ["mark", /^(?:portes?|doors?|types?(?: de portes?)?|type porte)$/],
] as const;
const HARDWARE_RULES = [
  ["set", /\b(?:ensembles?|sets?|garnitures?|groupes?)\b/],
  ["perLeaf", /\b(?:vantail|vantaux|vtx|battants?|leaf|leaves)\b/],
  ["perOpening", /^(?:par|per|qte|qt|quantite|nb|nbre|nombre|qty|quantity)\b.*\b(?:ouvertures?|portes?|blocs?|baies?|openings?|doors?)$/],
  ["part", /\b(?:designation|libelle|description)\b/],
  ["part", /\b(?:articles?|elements?|produits?|composants?|accessoires?|quincaillerie|items?|parts?|pieces?|organes?)\b/],
  ["perOpening", /^(?:quantite|qte|qt|qty|quantity|nombre|nbre|nb)$/],
  ["set", /\b(?:code|ref|reference|repere)\b/],
] as const;
type ScheduleField = (typeof SCHEDULE_RULES)[number][0];
type HardwareField = (typeof HARDWARE_RULES)[number][0];
/** The columns read when no heading is recognised: those of the paste format shown as an example. */
const SCHEDULE_ORDER: Record<ScheduleField, number> = { mark: 0, leaves: 1, hardware: 2, quantity: 3 };
const HARDWARE_ORDER: Record<HardwareField, number> = { set: 0, part: 1, perOpening: 2, perLeaf: 3 };
const TOTALS = new Set(["total", "sous total", "total general", "totaux"]);

function mapColumns<F extends string>(cells: readonly string[], rules: readonly (readonly [F, RegExp])[]) {
  const folded = cells.map(foldWords);
  const columns = new Map<F, number>();
  const taken = new Set<number>();
  for (const [field, pattern] of rules) {
    if (columns.has(field)) continue;
    const index = folded.findIndex((text, column) => text !== "" && !taken.has(column) && pattern.test(text));
    if (index < 0) continue;
    columns.set(field, index);
    taken.add(index);
  }
  return columns;
}

/** The headings row, among the first ones, that names every required field; else the default order. */
function locate<F extends string>(matrix: Matrix, rules: readonly (readonly [F, RegExp])[], required: (columns: Map<F, number>) => boolean,
  order: Record<F, number>) {
  for (const [index, cells] of matrix.slice(0, HEADING_ROWS).entries()) {
    if (cells.filter((cell) => cell.trim()).length < 2) continue;
    const columns = mapColumns(cells, rules);
    if (required(columns)) return { header: index, columns };
  }
  return { header: null, columns: new Map(Object.entries(order) as [F, number][]) };
}

/** Rows read after the headings: blank rows, totals and repeated headings are passed over without a word. */
function* bodyRows(matrix: Matrix, header: number | null, firstRow: number) {
  const heading = header === null ? null : matrix[header]!.map(foldWords).join("|");
  for (let index = header === null ? 0 : header + 1; index < matrix.length; index += 1) {
    const cells = matrix[index]!;
    const first = cells.find((cell) => cell.trim());
    if (first === undefined || TOTALS.has(foldWords(first)) || cells.map(foldWords).join("|") === heading) continue;
    yield { cells, row: firstRow + index };
  }
}

const tidy = (text: string) => text.normalize("NFC").replace(/\s+/g, " ").trim();
/** Marks and set codes compare without case or spaces: « p 01 » on the plan is « P01 » in the schedule. */
const markKey = (text: string) => text.normalize("NFKC").toLocaleUpperCase("fr").replace(/\s+/g, "");
const LEAF_WORD = /^(?:v|vt|vtl|vtx|vantail|vantaux|battants?)$/;

/** « 2 », « 2 vantaux », « 2V », « double », « 2,00 » are two leaves; a door with any other count is left to the user. */
function leafCount(text: string): 1 | 2 | null {
  const words = foldWords(text).replace(/^(\d)(v|vt|vtl|vtx)\b/, "$1 $2").split(" ").filter((word) => !LEAF_WORD.test(word));
  const value = words.join(" ").replace(/^(\d+) 0+$/, "$1");
  if (/^(?:1|un|une|simple)$/.test(value)) return 1;
  return /^(?:2|deux|double)$/.test(value) ? 2 : null;
}

/** A whole count, as a spreadsheet may write it: « 3 », « 3,00 », « 3 u », « 1 000 ». */
function wholeCount(text: string) {
  const match = /^(\d{1,6})(?:[.,]0+)?(?:u|pce?s?|pi[eè]ces?|ex)?\.?$/i.exec(text.replace(/\s+/g, ""));
  return match ? Number(match[1]) : null;
}

const cellOf = <F extends string>(cells: readonly string[], columns: Map<F, number>, field: F) => {
  const column = columns.get(field);
  return column === undefined ? "" : (cells[column] ?? "").trim();
};

/** The door schedule of a sheet: a repère, its leaves, its hardware set and, when the sheet gives one, its quantity. */
export function readDoorScheduleRows(matrix: Matrix, firstRow = 1): DoorScheduleReading {
  const { header, columns } = locate(matrix, SCHEDULE_RULES, (found) => found.has("mark") && found.has("leaves"), SCHEDULE_ORDER);
  const entries: DoorScheduleEntry[] = [];
  const issues: DoorTableIssue[] = [];
  for (const { cells, row } of bodyRows(matrix, header, firstRow)) {
    const cell = (field: ScheduleField) => cellOf(cells, columns, field);
    const mark = tidy(cell("mark"));
    if (!mark) {
      issues.push({ row, message: "repère manquant" });
      continue;
    }
    const leaves = leafCount(cell("leaves"));
    if (!leaves) {
      issues.push({ row, message: cell("leaves") ? `${mark} · vantaux « ${cell("leaves")} » : 1 ou 2 attendu`
        : `${mark} · nombre de vantaux manquant` });
      continue;
    }
    const written = cell("quantity");
    const quantity = written ? wholeCount(written) : null;
    if (written && quantity === null) {
      issues.push({ row, message: `${mark} · quantité « ${written} » : nombre entier attendu` });
      continue;
    }
    entries.push({ mark, leaves, hardware: tidy(cell("hardware")), quantity, row });
  }
  return { entries, issues, headerRow: header === null ? null : firstRow + header,
    hasQuantity: columns.has("quantity") && entries.some((entry) => entry.quantity !== null) };
}

/**
 * The hardware sets of a sheet. A set's code is often written once above its lines, or in a merged cell: a line
 * without a code belongs to the set above it.
 */
export function readHardwareSetRows(matrix: Matrix, firstRow = 1): HardwareSetReading {
  const { header, columns } = locate(matrix, HARDWARE_RULES,
    (found) => found.has("set") && found.has("part") && (found.has("perOpening") || found.has("perLeaf")), HARDWARE_ORDER);
  const entries: HardwareSetEntry[] = [];
  const issues: DoorTableIssue[] = [];
  let current = "";
  for (const { cells, row } of bodyRows(matrix, header, firstRow)) {
    const cell = (field: HardwareField) => cellOf(cells, columns, field);
    const written = tidy(cell("set"));
    const part = tidy(cell("part"));
    const opening = cell("perOpening"), leaf = cell("perLeaf");
    if (written) current = written;
    // A set's heading line: its code alone, the lines below it take it.
    if (written && !part && !opening && !leaf) continue;
    const set = written || current;
    if (!set || !part) {
      issues.push({ row, message: !set && !part ? "ensemble et article manquants"
        : !set ? `${part} · ensemble manquant` : `${set} · article manquant` });
      continue;
    }
    const perOpening = opening ? wholeCount(opening) : 0;
    const perLeaf = leaf ? wholeCount(leaf) : 0;
    if (perOpening === null || perLeaf === null) {
      issues.push({ row, message: `${set} · ${part} · quantité « ${perOpening === null ? opening : leaf} » : nombre entier attendu` });
      continue;
    }
    if (perOpening === 0 && perLeaf === 0) {
      issues.push({ row, message: `${set} · ${part} · aucune quantité par ouverture ni par vantail` });
      continue;
    }
    entries.push({ set, part, perOpening, perLeaf, row });
  }
  return { entries, issues, headerRow: header === null ? null : firstRow + header };
}

export function readDoorTable(kind: DoorTableKind, matrix: Matrix, firstRow = 1): DoorTable {
  return kind === "schedule" ? { kind, reading: readDoorScheduleRows(matrix, firstRow) }
    : { kind, reading: readHardwareSetRows(matrix, firstRow) };
}

/** Cells typed, pasted from a spreadsheet or read from a CSV: « ; », « , » or tab, RFC 4180 quotes, a UTF-8 BOM. */
export function doorTableMatrix(text: string): { matrix: string[][] } | { refusal: string } {
  const clean = text.replace(/^﻿/, "");
  const { rows, truncatedRows, unclosedQuoteRow } = parseItemTemplateCsv(clean, itemTemplateCsvSeparator(clean),
    DOOR_TABLE_MAX_ROWS, MAX_COLUMNS);
  if (unclosedQuoteRow) return { refusal: `Le guillemet ouvert ligne ${unclosedQuoteRow} n’est jamais refermé.` };
  return truncatedRows ? { refusal: REFUSALS.large } : { matrix: rows };
}

/** A CSV's text: UTF-8 (its BOM dropped), else Windows-1252, as a French Excel writes it. */
function decodedText(bytes: ArrayBuffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

type Xlsx = typeof import("xlsx");

/** A sheet's text cells within the bounds; null when it holds more rows than a door table can. */
function sheetMatrix(xlsx: Xlsx, sheet: import("xlsx").WorkSheet) {
  const data = (sheet["!data"] ?? []) as Array<Array<import("xlsx").CellObject | undefined> | undefined>;
  let lastRow = -1;
  data.forEach((cells, row) => {
    if (cells?.some((cell) => cell && cell.v !== undefined && cell.v !== null && cell.v !== "")) lastRow = row;
  });
  if (lastRow >= DOOR_TABLE_MAX_ROWS) return null;
  const range = xlsx.utils.decode_range(String(sheet["!ref"] ?? "A1"));
  range.e.r = Math.min(range.e.r, Math.max(lastRow, range.s.r));
  range.e.c = Math.min(range.e.c, range.s.c + MAX_COLUMNS - 1);
  const matrix = xlsx.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, blankrows: true, defval: "", range })
    .map((cells) => cells.map((cell) => (cell === null || cell === undefined ? "" : String(cell))));
  return { matrix, firstRow: range.s.r + 1 };
}

const filled = (matrix: Matrix) => matrix.some((cells) => cells.some((cell) => cell.trim()));

/**
 * The door schedule or the hardware sets of a CSV or Excel file. In a workbook, the first sheet whose headings name
 * the table is read: one workbook can hold both tables. A sheet whose headings are not recognised is read in the
 * default column order, and its lines then say what they lack.
 */
export async function readDoorTableFile(file: Pick<File, "name" | "size" | "arrayBuffer">, kind: DoorTableKind):
  Promise<DoorTableFile | { refusal: string }> {
  if (file.size > DOOR_TABLE_FILE_MAX_BYTES) return { refusal: REFUSALS.heavy };
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase() ?? "";
  if (!TEXT_EXTENSIONS.has(extension) && !WORKBOOK_EXTENSIONS.has(extension)) return { refusal: REFUSALS.kind };
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > DOOR_TABLE_FILE_MAX_BYTES) return { refusal: REFUSALS.heavy };
  if (TEXT_EXTENSIONS.has(extension)) {
    const table = doorTableMatrix(decodedText(bytes));
    if ("refusal" in table) return table;
    return filled(table.matrix) ? { ...readDoorTable(kind, table.matrix), sheet: null } : { refusal: REFUSALS.empty };
  }
  const xlsx = await import("xlsx");
  let workbook: import("xlsx").WorkBook;
  try {
    const names = xlsx.read(bytes, { type: "array", bookSheets: true }).SheetNames;
    workbook = xlsx.read(bytes, { type: "array", sheets: names.slice(0, MAX_SHEETS), sheetRows: DOOR_TABLE_MAX_ROWS + 1,
      dense: true, cellFormula: false, cellHTML: false, cellStyles: false });
  } catch {
    return { refusal: REFUSALS.unreadable };
  }
  let fallback: DoorTableFile | null = null;
  let tooLarge = false;
  for (const name of workbook.SheetNames.slice(0, MAX_SHEETS)) {
    const sheet = workbook.Sheets[name];
    const table = sheet && sheetMatrix(xlsx, sheet);
    if (table === null) tooLarge = true;
    if (!table || !filled(table.matrix)) continue;
    const read = { ...readDoorTable(kind, table.matrix, table.firstRow), sheet: name };
    if (read.reading.headerRow !== null) return read;
    fallback ??= read;
  }
  return fallback ?? { refusal: tooLarge ? REFUSALS.large : REFUSALS.empty };
}

const textCell = (value: string) => (/[;,"\t\r\n]|^\s|\s$/.test(value) ? `"${value.replaceAll("\"", "\"\"")}"` : value);

/** The lines read, written back as the cells of the text field, with headings that read them again the same way. */
export function doorTableText(table: DoorTable): string {
  const rows = table.kind === "schedule"
    ? [["Repère", "Vantaux", "Ensemble", ...(table.reading.hasQuantity ? ["Quantité"] : [])],
      ...table.reading.entries.map((entry) => [entry.mark, String(entry.leaves), entry.hardware,
        ...(table.reading.hasQuantity ? [entry.quantity === null ? "" : String(entry.quantity)] : [])])]
    : [["Ensemble", "Article", "Par ouverture", "Par vantail"],
      ...table.reading.entries.map((entry) => [entry.set, entry.part, String(entry.perOpening), String(entry.perLeaf)])];
  return rows.map((cells) => cells.map(textCell).join(";")).join("\n");
}

export type PlanOpening = { tag: string; reference: string };
export type DoorMarkLine = {
  mark: string;
  /** Openings of the plan bearing this repère, and their references. */
  plan: number;
  references: string[];
  /** The schedule's quantity for the repère; null when it gives none. */
  scheduled: number | null;
  leaves: 1 | 2 | null;
  hardware: string | null;
  /** Schedule rows of the repère. */
  rows: number[];
  gap: "plan-only" | "schedule-only" | null;
  issues: string[];
};
export type DoorScheduleReconciliation = {
  openings: number;
  /** Openings whose repère the schedule defines once, without contradiction. */
  matched: number;
  leaves: number;
  parts: { part: string; quantity: number }[];
  marks: DoorMarkLine[];
  /** Repères of the plan the schedule does not hold: their hardware is not counted. */
  missingFromSchedule: DoorMarkLine[];
  /** Repères of the schedule no opening of the plan bears. */
  missingFromPlan: DoorMarkLine[];
  /** Repères on both sides whose leaves, set or quantity disagree. */
  inconsistencies: DoorMarkLine[];
  review: string[];
};

const distinct = (values: readonly string[]) => [...new Map(values.map((value) => [markKey(value), value])).values()];

/**
 * The plan's openings set against the door schedule and its hardware sets. The plan gives the count: a quantity the
 * schedule states is checked against it, never used in its place. A repère whose schedule lines contradict each other
 * is not counted. Without any hardware set, only the repères are reconciled.
 */
export function reconcileDoorSchedule(openings: readonly PlanOpening[], schedule: readonly DoorScheduleEntry[],
  hardware: readonly HardwareSetEntry[]): DoorScheduleReconciliation {
  const sets = new Map<string, HardwareSetEntry[]>();
  // An article is named as the sets table first writes it, whichever repère counts it first.
  const partNames = new Map<string, string>();
  const partKey = (name: string) => name.normalize("NFC").toLocaleLowerCase("fr").replace(/\s+/g, " ").trim();
  for (const item of hardware) {
    if (!item.part.trim() || ![item.perOpening, item.perLeaf].every((n) => Number.isSafeInteger(n) && n >= 0)) {
      throw new Error("Quantité de quincaillerie invalide.");
    }
    const key = markKey(item.set);
    sets.set(key, [...(sets.get(key) ?? []), item]);
    if (!partNames.has(partKey(item.part))) partNames.set(partKey(item.part), tidy(item.part));
  }
  const lines = new Map<string, { line: DoorMarkLine; entries: DoorScheduleEntry[] }>();
  const lineOf = (mark: string) => {
    const key = markKey(mark);
    const found = lines.get(key);
    if (found) return found;
    const created = { line: { mark, plan: 0, references: [], scheduled: null, leaves: null, hardware: null, rows: [], gap: null,
      issues: [] } as DoorMarkLine, entries: [] as DoorScheduleEntry[] };
    lines.set(key, created);
    return created;
  };
  for (const opening of openings) {
    const { line } = lineOf(tidy(opening.tag));
    line.plan += 1;
    line.references.push(opening.reference);
  }
  for (const entry of schedule) {
    const found = lineOf(tidy(entry.mark));
    found.entries.push(entry);
    found.line.rows.push(entry.row);
  }
  const ordered = [...lines.entries()].sort(([a], [b]) => a.localeCompare(b, "fr", { numeric: true })).map(([, found]) => found);
  const parts = new Map<string, { part: string; quantity: number }>();
  let matched = 0;
  let leaves = 0;
  for (const { line, entries } of ordered) {
    if (!entries.length) {
      line.gap = "plan-only";
      line.issues.push("absent de la nomenclature");
      continue;
    }
    const leafValues = [...new Set(entries.map((entry) => entry.leaves))];
    // A line that leaves the set blank (a merged cell, a continuation) does not contradict one that names it.
    const setValues = distinct(entries.map((entry) => entry.hardware).filter(Boolean));
    line.scheduled = entries.every((entry) => entry.quantity !== null)
      ? entries.reduce((sum, entry) => sum + entry.quantity!, 0) : null;
    if (leafValues.length === 1) line.leaves = leafValues[0]!;
    if (setValues.length === 1) line.hardware = setValues[0]!;
    if (!line.plan) {
      if (line.scheduled !== 0) {
        line.gap = "schedule-only";
        line.issues.push("non repéré sur le plan");
      }
      continue;
    }
    if (leafValues.length > 1) line.issues.push(`vantaux contradictoires (${leafValues.join(" et ")})`);
    if (setValues.length > 1) line.issues.push(`ensembles contradictoires (${setValues.join(", ")})`);
    if (line.scheduled !== null && line.scheduled !== line.plan) {
      line.issues.push(`${line.scheduled} en nomenclature, ${line.plan} sur le plan`);
    }
    if (line.leaves === null || setValues.length > 1) continue;
    matched += line.plan;
    leaves += line.plan * line.leaves;
    if (!sets.size) continue;
    const items = line.hardware ? sets.get(markKey(line.hardware)) : undefined;
    if (!items) {
      line.issues.push(line.hardware ? `ensemble « ${line.hardware} » absent des ensembles` : "ensemble de quincaillerie non renseigné");
      continue;
    }
    for (const item of items) {
      const key = partKey(item.part);
      const total = parts.get(key) ?? { part: partNames.get(key)!, quantity: 0 };
      total.quantity += line.plan * (item.perOpening + line.leaves * item.perLeaf);
      parts.set(key, total);
    }
  }
  const marks = ordered.map(({ line }) => line);
  return {
    openings: openings.length,
    matched,
    leaves,
    parts: [...parts.values()].sort((a, b) => a.part.localeCompare(b.part, "fr", { numeric: true })),
    marks,
    missingFromSchedule: marks.filter((line) => line.gap === "plan-only"),
    missingFromPlan: marks.filter((line) => line.gap === "schedule-only"),
    inconsistencies: marks.filter((line) => !line.gap && line.issues.length > 0),
    review: marks.filter((line) => line.issues.length).map((line) => `${line.mark} · ${line.issues.join(" · ")}`),
  };
}

/** A cell of the exported CSV: a text that a spreadsheet would run as a formula is kept inert. */
function csvCell(value: string | number) {
  if (typeof value === "number") return String(value);
  const safe = neutralizeCsvFormulaCell(value);
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll("\"", "\"\"")}"` : safe;
}

/** The reconciliation as a CSV a French Excel opens as is: semicolons, UTF-8 with its mark, one table per block. */
export function doorReconciliationCsv(result: DoorScheduleReconciliation, source: string): string {
  const rows: (string | number)[][] = [
    ["Source", source],
    ["Ouvertures sur le plan", result.openings],
    ["Ouvertures rapprochées", result.matched],
    ["Vantaux comptés", result.leaves],
    [],
    ["Article", "Quantité"],
    ...result.parts.map((part) => [part.part, part.quantity]),
    [],
    ["Repère", "Ouvertures sur le plan", "Quantité en nomenclature", "Vantaux", "Ensemble", "Écart"],
    ...result.marks.map((line) => [line.mark, line.plan, line.scheduled ?? "", line.leaves ?? "", line.hardware ?? "",
      line.issues.join(" · ")]),
  ];
  return `﻿${rows.map((cells) => cells.map(csvCell).join(";")).join("\r\n")}\r\n`;
}
