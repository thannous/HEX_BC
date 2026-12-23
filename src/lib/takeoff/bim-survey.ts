import { cadCsvCell } from "@/lib/cad/quantities";
import { formatDecimalInput, normalizeDecimalInputText } from "@/lib/numeric-input/parsers";
import { stripAccents } from "@/lib/text/fold";
import { measurementUnitToken, normalizeMeasurementUnit } from "@/lib/units/normalize";
import type { ItemTemplateSheet } from "./item-template-file-read";

export const QUANTITY_SCALE = 1_000_000;
const QUANTITY_LIMIT = 1_000_000_000 * QUANTITY_SCALE;
const NOTE_PREFIX = "Relevé BIM · ";
const DOCUMENT_ID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export type BimSurveyRow = { number: number; cells: string[]; objectKey: string | null; readNumber: (column: number) => number | null };

const QUANTITY_HEADINGS = new Map([
  ["quantite", ""], ["quantity", ""], ["qte", ""], ["quantite longueur", ""],
  ["nombre", "u"], ["count", "u"], ["longueur m", "m"], ["length m", "m"],
  ["longueur ml", "ml"], ["surface m2", "m²"], ["area m2", "m²"],
  ["volume m3", "m³"], ["longueur mm", "mm"], ["longueur cm", "cm"],
]);

export function bimSurveySearchText(text: string) {
  return stripAccents(text.toLowerCase().normalize("NFKC")).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function bimSurveyUnitKey(unit: string) {
  return normalizeMeasurementUnit(unit).unitCode ?? measurementUnitToken(unit);
}

export function bimSurveyUnitFromHeading(heading: string) {
  return QUANTITY_HEADINGS.get(bimSurveySearchText(heading)) ?? "";
}

function headerIndex(headings: string[], aliases: string[]) {
  return headings.findIndex(text => aliases.includes(bimSurveySearchText(text)));
}

export function readBimSurveySheet(sheet: ItemTemplateSheet, expectedUnit: string | null, headingRow?: number) {
  const firstNonempty = sheet.matrix.findIndex(cells => cells.some(cell => cell.trim()));
  const recognized = sheet.matrix.slice(0, 30).findIndex(cells => cells.filter(cell => cell.trim()).length > 1
    && cells.some(cell => QUANTITY_HEADINGS.has(bimSurveySearchText(cell))));
  const first = headingRow ?? (recognized >= 0 ? recognized : firstNonempty);
  const headings = sheet.matrix[first]?.map(cell => cell.trim()) ?? [];
  const quantityColumns = headings.flatMap((heading, index) => QUANTITY_HEADINGS.has(bimSurveySearchText(heading)) ? [index] : []);
  const matchingQuantity = expectedUnit && quantityColumns.find(index =>
    bimSurveyUnitKey(bimSurveyUnitFromHeading(headings[index])) === bimSurveyUnitKey(expectedUnit));
  const quantity = typeof matchingQuantity === "number" ? matchingQuantity : quantityColumns.length === 1 ? quantityColumns[0] : -1;
  const unit = headerIndex(headings, ["unite", "unit", "uom"]);
  const globalId = headerIndex(headings, ["globalid", "global id", "ifc guid", "guid ifc", "ifc globalid", "ifc global id"]);
  const objectId = headerIndex(headings, ["id objet", "object id", "id element", "element id", "revit id"]);
  const file = headerIndex(headings, ["fichier", "fichier source", "nom du fichier", "modele source", "modele", "file", "model", "source file"]);
  const label = headerIndex(headings, ["designation", "nom", "name", "element", "objet", "object", "type"]);
  const rows = sheet.matrix.slice(first + 1).flatMap((cells, index): BimSurveyRow[] => {
    if (!cells.some(cell => cell.trim())) return [];
    const guid = cells[globalId]?.trim();
    const id = cells[objectId]?.trim();
    const objectKey = guid ? `ifc:${guid}` : id ? JSON.stringify([cells[file]?.trim() ?? "", id]) : null;
    const rowIndex = first + index + 1;
    return [{ number: sheet.firstRow + rowIndex, cells, objectKey,
      readNumber: column => sheet.readNumber?.(rowIndex, column) ?? null }];
  });
  return { headings, rows, quantity, unit, label, headerIndex: first };
}

export type BimSurveyColumns = { quantity: number; unit: number; fixedUnit: string; label: number };

export function readBimSurveyValue(row: BimSurveyRow, columns: BimSurveyColumns) {
  const first = bimSurveySearchText(row.cells[columns.label] || row.cells.find(cell => cell.trim()) || "");
  if (["total", "sous total", "total general", "grand total", "subtotal"].includes(first)) return null;
  const unit = (columns.unit >= 0 ? row.cells[columns.unit] ?? "" : columns.fixedUnit).trim();
  if (!unit || unit.length > 16 || !bimSurveyUnitKey(unit) || /[\p{Cc}]/u.test(unit)) return null;
  const native = row.readNumber(columns.quantity);
  const amount = normalizeDecimalInputText(native === null ? row.cells[columns.quantity] ?? "" : formatDecimalInput(native));
  if (!amount || amount.startsWith("-")) return null;
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.slice(6).replace(/0/g, "")) return null;
  const scaled = Number(whole) * QUANTITY_SCALE + Number(fraction.slice(0, 6).padEnd(6, "0"));
  return scaled > 0 && scaled < QUANTITY_LIMIT ? { scaled, unit } : null;
}

/** A selected row contributes once, in the same unit as every other row and the poste. */
export function totalBimSurvey(rows: BimSurveyRow[], columns: BimSurveyColumns, expectedUnit: string | null) {
  let total = 0;
  let unit = expectedUnit?.trim() || null;
  const seen = new Set<string>();
  for (const row of rows) {
    const value = readBimSurveyValue(row, columns);
    if (!value) return { error: "row" } as const;
    if (row.objectKey && seen.has(row.objectKey)) return { error: "duplicate" } as const;
    if (row.objectKey) seen.add(row.objectKey);
    if (unit && bimSurveyUnitKey(unit) !== bimSurveyUnitKey(value.unit)) return { error: "unit" } as const;
    unit ??= value.unit;
    total += value.scaled;
    if (total >= QUANTITY_LIMIT) return { error: "total" } as const;
  }
  if (!unit || total === 0) return { error: "empty" } as const;
  return { quantity: total / QUANTITY_SCALE, unit } as const;
}

export function daluxSurveyUrl(text: string) {
  try {
    const url = new URL(text.trim());
    const dalux = url.hostname === "dalux.com" || url.hostname.endsWith(".dalux.com");
    return dalux && url.protocol === "https:" && !url.username && !url.password && !url.port ? url.href : null;
  } catch {
    return null;
  }
}

export function makeBimSurveyCsv(input: {
  source: string; sheet: string; heading: string; headings: string[]; rows: BimSurveyRow[]; columns: BimSurveyColumns; view: string | null;
}) {
  const { source, sheet, heading, headings, rows, columns, view } = input;
  const columnCount = Math.max(headings.length, ...rows.map(row => row.cells.length));
  const header = ["Relevé source", "Feuille", "Ligne source", "Colonne mesurée", "Quantité retenue", "Unité retenue", "Vue Dalux", ...headings];
  const lines = [header, ...rows.map(row => {
    const value = readBimSurveyValue(row, columns)!;
    return [source, sheet, String(row.number), heading, String(value.scaled / QUANTITY_SCALE).replace(".", ","), value.unit, view ?? "",
      ...Array.from({ length: columnCount }, (_, at) => row.cells[at] ?? "")];
  })];
  return `\uFEFF${lines.map(cells => cells.map(cell => cadCsvCell(cell.trim())).join(";")).join("\r\n")}\r\n`;
}

export function bimSurveyEntryNote(documentId: string) {
  if (!DOCUMENT_ID.test(documentId)) return null;
  return NOTE_PREFIX + documentId;
}

export function bimSurveyDocumentId(note: string | null | undefined) {
  if (!note?.startsWith(NOTE_PREFIX)) return null;
  const documentId = note.slice(NOTE_PREFIX.length);
  return DOCUMENT_ID.test(documentId) ? documentId : null;
}
