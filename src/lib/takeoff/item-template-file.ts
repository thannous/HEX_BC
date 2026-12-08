/**
 * An item template's exported files, in the browser: the Excel export (its « Gabarit » sheet, one row per line, the
 * columns the import recognises, so that exporting then importing gives the same lines back) and the JSON definition. Reading an
 * imported file is item-template-file-read.ts.
 */
import { downloadBlob } from "@/lib/browser-download";

import type { ItemTemplateDefinition } from "./item-template";
import { ITEM_TEMPLATE_SHEET_NAME } from "./item-template-file-read";
import { itemTemplateSlug } from "./item-template-ids";
import { joinItemTemplateSynonyms } from "./item-template-import";

/** The export's headings, in order: what `guessItemTemplateColumns` recognises, column by column. */
export const ITEM_TEMPLATE_EXPORT_HEADERS = [
  "Famille", "ID famille", "ID poste", "Référence", "Désignation", "Unité", "Base de mesure",
  "Réseau", "Matériau", "DN", "Convention", "Périmètre", "Synonymes",
] as const;
export type ItemTemplateHeading = (typeof ITEM_TEMPLATE_EXPORT_HEADERS)[number];

type Family = ItemTemplateDefinition["families"][number];
type Line = Family["lines"][number];

/** What each heading's cell holds for a line of a family. */
const CELLS: Record<ItemTemplateHeading, (family: Family, line: Line) => string> = {
  "Famille": (family) => family.title,
  "ID famille": (family) => family.id,
  "ID poste": (_, line) => line.id,
  "Référence": (_, line) => line.reference ?? "",
  "Désignation": (_, line) => line.label,
  "Unité": (_, line) => line.expectedUnit ?? "",
  "Base de mesure": (_, line) => line.measurementBasis ?? "",
  "Réseau": (_, line) => line.qualifiers.network ?? "",
  "Matériau": (_, line) => line.qualifiers.material ?? "",
  "DN": (_, line) => line.qualifiers.diameter ?? "",
  "Convention": (_, line) => line.qualifiers.convention ?? "",
  "Périmètre": (_, line) => line.qualifiers.scope ?? "",
  "Synonymes": (_, line) => joinItemTemplateSynonyms(line.synonyms),
};

/**
 * One row per line, in the template's order, a cell per heading given (the export's 13 by default): every cell a text,
 * empty when the line has no value.
 */
export function itemTemplateExportRows(definition: ItemTemplateDefinition,
  headers: readonly ItemTemplateHeading[] = ITEM_TEMPLATE_EXPORT_HEADERS): string[][] {
  return definition.families.flatMap((family) => family.lines.map((line) => headers.map((heading) => CELLS[heading](family, line))));
}

const fileBase = (definition: ItemTemplateDefinition) => `gabarit-${itemTemplateSlug(definition.title || "postes")}`;

/**
 * A sheet of text cells. Its columns are sized on `widthRows` (its own rows when not given): a header row alone can be
 * sized on the lines it will hold, a guide on its table rather than on its sentences, which run over the empty cells.
 */
export type ItemTemplateSheetSpec = {
  name: string; rows: readonly (readonly string[])[]; maxWidth?: number; widthRows?: readonly (readonly string[])[];
};

/** A sheet of text cells, each column as wide as its longest text, within 8 and `maxWidth` characters. */
function textSheet(xlsx: typeof import("xlsx"), spec: ItemTemplateSheetSpec) {
  const sheet = xlsx.utils.aoa_to_sheet(spec.rows.map((row) => [...row]));
  const sized = spec.widthRows ?? spec.rows;
  const columns = Math.max(...sized.map((row) => row.length));
  sheet["!cols"] = Array.from({ length: columns }, (_, column) =>
    ({ wch: Math.min(Math.max(...sized.map((row) => (row[column] ?? "").length), 8), spec.maxWidth ?? 60) }));
  return sheet;
}

/** A workbook of text-cell sheets (no number, date or formula is read into them), in the order given. */
export async function itemTemplateSheetsWorkbook(sheets: readonly ItemTemplateSheetSpec[]) {
  const xlsx = await import("xlsx");
  const workbook = xlsx.utils.book_new();
  for (const spec of sheets) xlsx.utils.book_append_sheet(workbook, textSheet(xlsx, spec), spec.name);
  const bytes = xlsx.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

/** The « Gabarit » sheet's rows of a definition: the headings given (the export's 13 by default), then one row per line. */
export const itemTemplateSheetRows = (definition: ItemTemplateDefinition,
  headers: readonly ItemTemplateHeading[] = ITEM_TEMPLATE_EXPORT_HEADERS) =>
  [[...headers], ...itemTemplateExportRows(definition, headers)];

/** The Excel file of a definition: its « Gabarit » sheet alone. */
export function itemTemplateWorkbook(definition: ItemTemplateDefinition) {
  return itemTemplateSheetsWorkbook([{ name: ITEM_TEMPLATE_SHEET_NAME, rows: itemTemplateSheetRows(definition) }]);
}

export async function downloadItemTemplateWorkbook(definition: ItemTemplateDefinition) {
  downloadBlob(await itemTemplateWorkbook(definition), `${fileBase(definition)}.xlsx`);
}

export function downloadItemTemplateJson(definition: ItemTemplateDefinition) {
  downloadBlob(new Blob([`${JSON.stringify(definition, null, 2)}\n`], { type: "application/json" }), `${fileBase(definition)}.json`);
}
