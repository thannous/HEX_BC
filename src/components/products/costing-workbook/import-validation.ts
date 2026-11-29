import { validateDraftProducts } from "@/lib/catalogue/import-review-client";
import { bulkValidationSummary, CATALOGUE_BULK_INCOMPLETE, CATALOGUE_IMPORT_UNDO_IN_PROGRESS } from "@/lib/catalogue/import-review-feedback";
import { catalogueErrorMessage } from "@/lib/catalogue/supplier-items-client";
import { isEstimateApiError } from "@/lib/estimates/client-errors";
import { asRecord } from "@/lib/value-guards";

/** What « Importer et valider » says of the drafts it validated (TI-711). */
export type Feedback = { text: string; failed: boolean };

/** Validates the complete drafts of the import just made; `left` is said when some of them stay to validate. */
export async function validateImport(batchId: string, created: number, left: string): Promise<Feedback> {
  try {
    const checked = await validateDraftProducts({ import_batch_id: batchId });
    const failed = checked.validated !== created || checked.incomplete > 0 || checked.skipped > 0;
    return { text: failed ? `${bulkValidationSummary(checked)} ${left}` : bulkValidationSummary(checked), failed };
  } catch (failure) {
    return { text: `${catalogueErrorMessage(failure, "La validation du lot n’a pas pu être confirmée.")} ${left}`, failed: true };
  }
}

/** The same for the drafts an « Importer et valider » created before it stopped, with what became of them. */
export async function validateStoppedImport(batchId: string, created: number, startedImport: string): Promise<Feedback> {
  const left = `Ils sont dans ${startedImport} : validez-les depuis les imports récents.`;
  try {
    const checked = await validateDraftProducts({ import_batch_id: batchId });
    const summary = `Brouillons créés avant l’arrêt : ${bulkValidationSummary(checked)}`;
    if (checked.validated === created && checked.incomplete === 0 && checked.skipped === 0) return { text: summary, failed: false };
    // Only the incomplete drafts wait in the recent imports. The others are neither validated here nor left as
    // drafts (skipped, or gone before the read): an undo of that import removed them, or somebody validated them.
    const waiting = checked.incomplete > 0 ? ` ${left}` : "";
    const gone = created - checked.validated - checked.incomplete > 0
      ? " Les brouillons qui manquent au compte ont été annulés ou validés entre-temps." : "";
    return { text: `${summary}${waiting}${gone}`, failed: true };
  } catch (failure) {
    // Somebody is undoing that import: its drafts are the undo's to remove, not ours to validate.
    if (isEstimateApiError(failure) && failure.code === CATALOGUE_IMPORT_UNDO_IN_PROGRESS) {
      return { text: `Les brouillons créés avant l’arrêt ne sont pas validés : ${startedImport} est en cours d’annulation.`, failed: true };
    }
    // The same undo, started between two blocks of the validation: the first blocks are validated, the rest is
    // the undo's.
    const stopped = isEstimateApiError(failure) && failure.code === CATALOGUE_BULK_INCOMPLETE ? asRecord(failure.details) : null;
    if (stopped?.cause === CATALOGUE_IMPORT_UNDO_IN_PROGRESS) {
      const committed = asRecord(stopped.committed);
      const done = committed && [committed.validated, committed.incomplete, committed.skipped].every((value) => typeof value === "number")
        ? `${bulkValidationSummary({ action: "validate", ...committed } as Parameters<typeof bulkValidationSummary>[0])} ` : "";
      return {
        text: `Brouillons créés avant l’arrêt : ${done}Les autres ne sont pas validés : ${startedImport} est en cours d’annulation.`,
        failed: true,
      };
    }
    return {
      text: `Brouillons créés avant l’arrêt : ${catalogueErrorMessage(failure, "La validation du lot n’a pas pu être confirmée.")} ${left}`,
      failed: true,
    };
  }
}
