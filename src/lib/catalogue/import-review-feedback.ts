import type { BulkValidateResult } from "@/lib/catalogue/import-review-contract";

export const CATALOGUE_BULK_INCOMPLETE = "CATALOGUE_BULK_INCOMPLETE";
/** 409: the drafts of an import are not validated while that import is being undone (refused by the database). */
export const CATALOGUE_IMPORT_UNDO_IN_PROGRESS = "CATALOGUE_IMPORT_UNDO_IN_PROGRESS";
export const CATALOGUE_IMPORT_UNDO_IN_PROGRESS_MESSAGE =
  "Cet import est en cours d’annulation : ses brouillons ne peuvent pas être validés tant qu’elle n’est pas terminée.";

export function bulkValidationSummary({ validated, incomplete, skipped }: BulkValidateResult) {
  return `${validated.toLocaleString("fr-FR")} ${validated === 1 ? "brouillon validé" : "brouillons validés"}. `
    + `${incomplete.toLocaleString("fr-FR")} ${incomplete === 1 ? "brouillon incomplet à compléter" : "brouillons incomplets à compléter"}. `
    + `${skipped.toLocaleString("fr-FR")} ${skipped === 1 ? "article ignoré" : "articles ignorés"}.`;
}
