import type { BulkValidateResult } from "@/lib/catalogue/import-review-contract";

export const CATALOGUE_BULK_INCOMPLETE = "CATALOGUE_BULK_INCOMPLETE";
/** 409: the drafts of an import are not validated while that import is being undone (refused by the database). */
export const CATALOGUE_IMPORT_UNDO_IN_PROGRESS = "CATALOGUE_IMPORT_UNDO_IN_PROGRESS";
export const CATALOGUE_IMPORT_UNDO_IN_PROGRESS_MESSAGE =
  "Cet import est en cours d’annulation : ses brouillons ne peuvent pas être validés tant qu’elle n’est pas terminée.";

const importDay = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Paris" });

/** The refusal naming the import being undone, for a selection that mixes its drafts with others. */
export function namedImportUndoInProgressMessage(batch: { source_name: string | null; created_at: string }) {
  const name = batch.source_name?.trim() ? ` « ${batch.source_name.trim()} »` : "";
  return `L’import${name} du ${importDay.format(new Date(batch.created_at))} est en cours d’annulation : `
    + "ses brouillons ne peuvent pas être validés tant qu’elle n’est pas terminée. "
    + "Reprenez l’annulation depuis « Imports récents » ou retirez ses articles de la sélection.";
}

export function bulkValidationSummary({ validated, incomplete, skipped }: BulkValidateResult) {
  return `${validated.toLocaleString("fr-FR")} ${validated === 1 ? "brouillon validé" : "brouillons validés"}. `
    + `${incomplete.toLocaleString("fr-FR")} ${incomplete === 1 ? "brouillon incomplet à compléter" : "brouillons incomplets à compléter"}. `
    + `${skipped.toLocaleString("fr-FR")} ${skipped === 1 ? "article ignoré" : "articles ignorés"}.`;
}
