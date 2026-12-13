import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { isConsultationRule, dossierDocumentState, savedCategory, type DossierDocument } from "@/lib/affaires/document-triage";

/** Filing a document never proves the client requires it. Open the original beside the decision. */
export function ConsultationRulesCheck({ projectId, documents }: {
  projectId: string; documents?: readonly DossierDocument[];
}) {
  if (!documents) return null;
  const active = documents.filter(doc => doc.uploadStatus === "uploaded" && !doc.isBeingDeleted);
  const rules = active.filter(isConsultationRule);
  const accepted = active.filter(doc => dossierDocumentState(doc) === "valid");
  return <div className="space-y-1 rounded-control border border-border p-2 text-sm">
    <strong>Livrables à vérifier au règlement</strong>
    <p>{accepted.some(doc => doc.detectedCategory === "dpgf") ? "DPGF reçue" : "DPGF non identifiée"}
      {" · "}{accepted.some(doc => doc.detectedCategory === "bpu_dqe") ? "BPU / DQE reçu" : "BPU / DQE non identifié"}</p>
    <p className="text-muted-foreground">Confirmez les pièces exigées avant de signaler un manque. Précisez le livrable et la page dans la décision.</p>
    {rules.length ? rules.map(doc => {
      const pdf = doc.mimeType === "application/pdf" || /\.pdf$/i.test(doc.fileName);
      const verified = savedCategory(doc) === "reglement" && dossierDocumentState(doc) === "valid";
      return doc.driveSource?.connectionAvailable === false ?
        <p key={doc.documentId}>{doc.fileName} · À rattacher dans Drive</p> :
        <a key={doc.documentId} className="block wrap-anywhere text-primary underline" target="_blank" rel="noopener noreferrer"
          href={pdf ? affaireIntakeFileUrl(projectId, doc.documentId, "preview") + "#page=1"
            : `/dashboard/affaires/${projectId}?view=dossier&intakeDocument=${doc.documentId}#intake`}>
          {verified ? "Ouvrir le règlement" : "Règlement à confirmer"} · {doc.fileName} {pdf && "· p. 1"} ↗
        </a>;
    }) : <p>Aucun règlement identifié. Vérifiez le classement des pièces.</p>}
  </div>;
}
