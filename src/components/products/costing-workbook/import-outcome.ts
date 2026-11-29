import type { CostingWorkbookImportReport, CostingWorkbookSupplierReferenceReport } from "@/lib/catalogue/costing-workbook-contract";
import {
  COSTING_WORKBOOK_FORMAT,
  COSTING_WORKBOOK_IMPORT_INCOMPLETE,
  COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN,
} from "@/lib/catalogue/costing-workbook-contract";
import { COSTING_WORKBOOK_TOO_HEAVY_WAY_OUT } from "@/lib/catalogue/costing-workbook-file";
import { asRecord } from "@/lib/value-guards";

/** What a request of the workbook import came back with: the report, an abort, or a refusal in the office's words. */

type Report = CostingWorkbookImportReport | CostingWorkbookSupplierReferenceReport;

export type Outcome =
  | { ok: true; report: Report }
  | { ok: false; aborted: true }
  | {
    ok: false; aborted: false; message: string; retry: boolean; stale: boolean; code: string | null;
    /** The server's own answer did not arrive (network, gateway) or cannot be read: what it did is unknown. */
    lost: boolean;
    /** What an import that stopped half-way had already created (COSTING_WORKBOOK_IMPORT_INCOMPLETE). */
    created?: CostingWorkbookImportReport;
  };

export function isReport(value: unknown): value is CostingWorkbookImportReport {
  const record = asRecord(value);
  return Boolean(
    record &&
      typeof record.new_articles === "number" &&
      typeof record.already_in_catalogue === "number" &&
      typeof record.supplier_references_not_imported === "number" &&
      Array.isArray(record.issues),
  );
}

/** A refusal in the server's words when it has some, in plain words otherwise. */
export function refusal(status: number, payload: unknown, sheet: string): Extract<Outcome, { aborted: false }> {
  const error = asRecord(asRecord(payload)?.error);
  const code = typeof error?.code === "string" ? error.code : null;
  const serverMessage = typeof error?.message === "string" && error.message.trim() ? error.message : null;
  // The schema's refusal (« Payload invalide. ») says nothing to the office: the screen's own sentence instead.
  const message = code === "VALIDATION_ERROR" ? null : serverMessage;
  // Drafts may have been created (an import stopped half-way), the catalogue changed meanwhile (409) or a supply
  // type chosen here is gone: the preview no longer holds, a new one counts what is left.
  const stale = code === COSTING_WORKBOOK_IMPORT_INCOMPLETE || code === COSTING_WORKBOOK_SUPPLY_TYPE_UNKNOWN || status === 409;
  let fallback: string;
  if (code === COSTING_WORKBOOK_IMPORT_INCOMPLETE) {
    fallback = "L’import s’est arrêté en cours de route. Relancez-le : il reprend où il s’est arrêté.";
  } else if (code === COSTING_WORKBOOK_FORMAT || status === 422) {
    fallback = "Ce classeur n’a pas la forme attendue.";
  } else if (status === 403) {
    fallback = "L’import du classeur est réservé aux administrateurs et aux ingénieurs.";
  } else if (status === 413) {
    fallback = `L’onglet « ${sheet} » est trop lourd pour être envoyé. ${COSTING_WORKBOOK_TOO_HEAVY_WAY_OUT}`;
  } else if (status === 400) {
    fallback = `Le serveur a refusé le contenu de l’onglet « ${sheet} ».`;
  } else {
    fallback = "L’import n’a pas abouti. Réessayez dans un instant.";
  }
  // The file itself is refused (format, rights, size, content): choosing it again changes nothing.
  const retry = stale || ![400, 403, 413, 422].includes(status);
  const created = code === COSTING_WORKBOOK_IMPORT_INCOMPLETE ? asRecord(error?.details)?.report : undefined;
  // Any server failure, even one with the server's own words, or a body that is not the server's refusal: nothing
  // says what was written before it.
  const lost = status >= 500 || !error;
  return { ok: false, aborted: false, message: message ?? fallback, retry, stale, code, lost, ...(isReport(created) ? { created } : {}) };
}
