/**
 * An item template's exported files, in the browser: the Excel export (one sheet, one row per line, the columns the
 * import recognises, so that exporting then importing gives the same lines back) and the JSON definition. Reading an
 * imported file is item-template-file-read.ts.
 */
import { downloadBlob } from "@/lib/browser-download";

import type { ItemTemplateDefinition } from "./item-template";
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

/** The Excel file of a definition: one sheet of text cells (no number, date or formula is read into them). */
export async function itemTemplateWorkbook(definition: ItemTemplateDefinition) {
  const xlsx = await import("xlsx");
  const rows = [[...ITEM_TEMPLATE_EXPORT_HEADERS], ...itemTemplateExportRows(definition)];
  const sheet = xlsx.utils.aoa_to_sheet(rows);
  sheet["!cols"] = ITEM_TEMPLATE_EXPORT_HEADERS.map((_, column) =>
    ({ wch: Math.min(Math.max(...rows.map((row) => row[column]!.length), 8), 60) }));
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, sheet, "Gabarit");
  const bytes = xlsx.write(workbook, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export async function downloadItemTemplateWorkbook(definition: ItemTemplateDefinition) {
  downloadBlob(await itemTemplateWorkbook(definition), `${fileBase(definition)}.xlsx`);
}

export function downloadItemTemplateJson(definition: ItemTemplateDefinition) {
  downloadBlob(new Blob([`${JSON.stringify(definition, null, 2)}\n`], { type: "application/json" }), `${fileBase(definition)}.json`);
}
