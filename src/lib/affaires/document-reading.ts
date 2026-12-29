import { isAffaireIntakeAnalysisStale, isAffaireIntakeReanalysisPending, type AffaireIntakeExtractedMetadata } from "./intake";
import type { DossierDocument } from "./document-triage";

export const readingLabels = {
  unread: "Non analysée",
  reading: "Analyse en cours",
  completed: "Analyse terminée",
  partial: "Analyse partielle",
  failed: "Échec de l'analyse",
} as const;

// A title block, a preview, a category, a completed batch and inventory links
// are not evidence of content analysis. Old samples have no coverage receipt.
export function storedReading(metadata: AffaireIntakeExtractedMetadata, issues: string[]) {
  if (metadata.contentReading) return metadata.contentReading.status;
  if (metadata.drawingPartial || metadata.presentation || metadata.drawingNotes?.length ||
    issues.some(issue => /lecture limitée|échantillon|analyse word limitée/i.test(issue))) return "partial";
  if (metadata.mailFindings) return "completed";
  if (issues.some(issue => /^(Analyse IA :|Analyse interrompue|Lecture de la source|Le fichier ne peut pas être lu)|analyse IA n.a pas abouti/i.test(issue))) return "failed";
  if (metadata.aiCategoryProposal || metadata.detectedLots.length || metadata.detectedVariants.length ||
    metadata.projectName || metadata.clientName || metadata.deadlineAt) return "partial";
  return "unread";
}

export function documentReading(document: DossierDocument): keyof typeof readingLabels {
  if (isAffaireIntakeAnalysisStale(document) || document.historicalRetryAvailable) return "failed";
  if (isAffaireIntakeReanalysisPending(document) || document.classificationStatus === "processing" ||
    document.classificationStatus === "queued" || document.readingPending) return "reading";
  const { transcriptionStatus: scan } = document;
  const reading = document.classificationStatus === "failed" ? "failed"
    : storedReading(document.extractedMetadata, document.issues);
  if (scan === "partial" || (scan === "failed" && reading === "completed") ||
    (scan === "completed" && reading === "failed")) return "partial";
  return reading === "unread" ? scan ?? (document.classificationSource === "ai" ? "partial" : "unread") : reading;
}
