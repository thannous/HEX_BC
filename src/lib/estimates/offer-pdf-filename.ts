import { sanitizeDownloadFilename } from "@/lib/download-filename";
import { isRecord } from "@/lib/value-guards";

type FrozenProjectName = { estimateReference: string | null; name: string };

/** Placeholder of a historical document without a commercial copy (no frozen reference nor affaire name). */
const HISTORICAL_OFFER_NAME = "Devis émis";

/**
 * Name of a published offer PDF, the same for the e-mail attachment and the editor download: the frozen
 * estimate reference (which already ends with `_V<n>` from version 2), else the frozen affaire name, else a
 * placeholder for a historical document. The e-mail payload hash includes it, so the result must not change.
 */
export function offerPdfFilename(project: FrozenProjectName | null | undefined): string {
  return `${sanitizeDownloadFilename(project?.estimateReference ?? project?.name ?? HISTORICAL_OFFER_NAME) || "devis"}.pdf`;
}

/** Same name read from a stored `client_contract_snapshot` (contract 1 or 2, or null for a historical document). */
export function offerPdfFilenameFromSnapshot(snapshot: unknown): string {
  const project = isRecord(snapshot) && isRecord(snapshot.project) ? snapshot.project : null;
  if (!project || typeof project.name !== "string") return offerPdfFilename(null);
  return offerPdfFilename({
    estimateReference: typeof project.estimateReference === "string" ? project.estimateReference : null,
    name: project.name,
  });
}

/**
 * Signed Storage link that downloads under `filename`. The parameter is set once, here: storage-js's
 * `createSignedUrl(…, { download })` runs `encodeURI` over an already encoded query, so `é` came back as `%25C3%25A9`
 * and Storage named the file `Devis_%C3%A9mis.pdf`.
 */
export function withDownloadFilename(signedUrl: string, filename: string): string {
  const url = new URL(signedUrl);
  url.searchParams.set("download", filename);
  return url.toString();
}
