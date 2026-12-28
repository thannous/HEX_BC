import { affaireIntakeFileUrl } from "@/lib/affaires/intake";
import { bimSurveyDocumentId } from "@/lib/takeoff/bim-survey";

export function BimSurveyEvidenceLink({ note, projectId }: { note: string; projectId: string }) {
  const documentId = bimSurveyDocumentId(note);
  if (!documentId) return note.replace(/^Source DPGF · /, "Source DPGF - ");
  return <a className="font-medium underline underline-offset-2" href={affaireIntakeFileUrl(projectId, documentId, "preview") + "?download=1"}>
    Télécharger le relevé BIM
  </a>;
}
