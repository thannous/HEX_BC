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

/** One row per line, in the template's order: every cell a text, empty when the line has no value. */
export function itemTemplateExportRows(definition: ItemTemplateDefinition): string[][] {
  return definition.families.flatMap((family) => family.lines.map((line) => [
    family.title, family.id, line.id, line.reference ?? "", line.label, line.expectedUnit ?? "", line.measurementBasis ?? "",
    line.qualifiers.network ?? "", line.qualifiers.material ?? "", line.qualifiers.diameter ?? "",
    line.qualifiers.convention ?? "", line.qualifiers.scope ?? "", joinItemTemplateSynonyms(line.synonyms),
  ]));
}

const fileBase = (definition: ItemTemplateDefinition) => `gabarit-${itemTemplateSlug(definition.title || "postes")}`;

/** A sheet of text cells written after « Gabarit » (the example's « Mode d’emploi »). */
export type ItemTemplateExtraSheet = { name: string; rows: readonly (readonly string[])[]; maxWidth?: number };

/** A sheet of text cells, each column as wide as its longest text, within 8 and `maxWidth` characters. */
function textSheet(xlsx: typeof import("xlsx"), rows: readonly (readonly string[])[], maxWidth: number) {
  const sheet = xlsx.utils.aoa_to_sheet(rows.map((row) => [...row]));
  const columns = Math.max(...rows.map((row) => row.length));
  sheet["!cols"] = Array.from({ length: columns }, (_, column) =>
    ({ wch: Math.min(Math.max(...rows.map((row) => (row[column] ?? "").length), 8), maxWidth) }));
  return sheet;
}

/**
 * The Excel file of a definition: the « Gabarit » sheet of text cells (no number, date or formula is read into them),
 * then the extra sheets given, in order.
 */
export async function itemTemplateWorkbook(definition: ItemTemplateDefinition, extraSheets: readonly ItemTemplateExtraSheet[] = []) {
  const xlsx = await import("xlsx");
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook,
    textSheet(xlsx, [[...ITEM_TEMPLATE_EXPORT_HEADERS], ...itemTemplateExportRows(definition)], 60), ITEM_TEMPLATE_SHEET_NAME);
  for (const extra of extraSheets) xlsx.utils.book_append_sheet(workbook, textSheet(xlsx, extra.rows, extra.maxWidth ?? 60), extra.name);
  const bytes = xlsx.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export async function downloadItemTemplateWorkbook(definition: ItemTemplateDefinition) {
  downloadBlob(await itemTemplateWorkbook(definition), `${fileBase(definition)}.xlsx`);
}

export function downloadItemTemplateJson(definition: ItemTemplateDefinition) {
  downloadBlob(new Blob([`${JSON.stringify(definition, null, 2)}\n`], { type: "application/json" }), `${fileBase(definition)}.json`);
}
