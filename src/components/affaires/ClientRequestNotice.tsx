import { documentReading, readingLabels } from "@/lib/affaires/document-reading";
import { savedCategory, type DossierDocument } from "@/lib/affaires/document-triage";

export const clientRequestLabel = "Document principal de la demande client";

export function ClientRequestNotice({ projectId, documents, preparing = false, cited }: {
  projectId: string;
  documents?: readonly DossierDocument[];
  preparing?: boolean;
  cited?: boolean;
}) {
  const request = documents?.find(doc => doc.clientRequest);
  if (!request) return null;
  const reading = documentReading(request);
  const reference = savedCategory(request) === "reference_estimate";
  if (preparing && !reference && reading === "completed") return null;
  const guidance = reference ? "Référence historique exclue des constats."
    : reading === "reading" ? "Attendez la fin de l'analyse."
    : reading === "unread" || reading === "failed" ? "Ouvrez la pièce et lancez son analyse avant le brief."
    : reading === "partial" ? "Vérifiez les passages manquants."
    : cited === false ? "Aucun constat ne cite cette pièce. Vérifiez la demande." : null;
  return <div className="wrap-anywhere text-xs">
    <strong>{clientRequestLabel}</strong>{" "}
    <a title="Ouvrir la demande" className="font-medium text-primary underline" href={`/dashboard/affaires/${projectId}?intakeDocument=${encodeURIComponent(request.documentId)}#intake`}>{request.fileName}</a>
    {" - "}{readingLabels[reading]}
    {guidance && <p className="mt-1 font-medium text-warning">{guidance}</p>}
  </div>;
}
