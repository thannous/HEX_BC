import { reclassifyAffaireDocuments, type ReclassifyAffaireDocumentInput } from "@/app/dashboard/affaires/_actions/intake";
import { CLASSIFICATION_BATCH_SIZE } from "@/lib/affaires/document-triage";

type Classification = Omit<ReclassifyAffaireDocumentInput, "projectId">;

/** Both dossier views keep only unconfirmed edits for a manual retry. */
export async function saveDocumentClassifications(
  projectId: string,
  documents: Classification[],
  progress: (message: string) => void,
) {
  const successful: string[] = [];
  const failures: Record<string, string> = {};
  for (let start = 0; start < documents.length; start += CLASSIFICATION_BATCH_SIZE) {
    const batch = documents.slice(start, start + CLASSIFICATION_BATCH_SIZE);
    progress(documents.length === 1 ? "Validation de la pièce…" :
      start ? `${start} pièces traitées sur ${documents.length}…` : `Validation de ${documents.length} pièces…`);
    try {
      const results = await reclassifyAffaireDocuments({ projectId, documents: batch });
      for (const { documentId, error } of results) {
        if (error === null) successful.push(documentId);
        else failures[documentId] = error;
      }
    } catch {
      // A transport failure can hide a committed write. Never replay it automatically.
      for (const { documentId } of documents.slice(start)) {
        failures[documentId] = "Validation interrompue. Vérifiez le dossier avant de réessayer.";
      }
      break;
    }
  }
  return { successful, failures };
}
