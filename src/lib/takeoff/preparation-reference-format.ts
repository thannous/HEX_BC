import { planReadingRole } from "./plan-reading-inputs";
import type { TakeoffPreparationSource } from "./preparation";

export function classifyPreparationReferenceFormat(document: { file_name: string; mime_type: string | null }): "pdf" | "csv" | "spreadsheet" | "text" | null {
  const extension = document.file_name.toLowerCase().split(".").pop();
  const mime = document.mime_type?.split(";")[0].trim().toLowerCase();
  if (extension === "pdf" || mime === "application/pdf") return "pdf";
  if (extension === "csv" || mime === "text/csv") return "csv";
  if (extension === "xls" || extension === "xlsx" || mime === "application/vnd.ms-excel" || mime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "spreadsheet";
  if (extension === "txt" || extension === "eml" || mime === "message/rfc822" || mime?.startsWith("text/")) return "text";
  return null;
}

export type PreparationReferenceFormat = NonNullable<ReturnType<typeof classifyPreparationReferenceFormat>>;

export function hasUnsupportedReferenceFormat(source: TakeoffPreparationSource) {
  return planReadingRole(source.kind) === "reference"
    && classifyPreparationReferenceFormat({ file_name: source.document_name, mime_type: source.mime_type }) === null;
}
