import {
  AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS,
  intakeCoverCategory,
  type AffaireIntakeDocumentKind,
  isAffaireIntakeDocumentAwaitingLaunch,
  isAffaireIntakeDocumentNeedingReview,
  isAffaireIntakeDocumentProcessing,
  isAffaireIntakeAnalysisStale,
  isAffaireIntakeReanalysisPending,
  isAffaireIntakeCadDocument,
  isIntakeEmail,
} from "@/lib/affaires/intake";
import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";

// One request covers the dossier overview. Longer selections are sent in bounded groups.
export const CLASSIFICATION_BATCH_SIZE = 10;

export type DossierDocument = AffaireIntakeWorkspace["documents"][number];
// The RC is an administrative annex. It must never enter the plan reader as a prescription.
export type DossierCategory = AffaireIntakeDocumentKind | "reglement";
export const dossierLabels = { ...AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS, reglement: "RC · Règlement de consultation" };
type FiledDocument = Pick<DossierDocument, "detectedCategory" | "extractedMetadata">;
export function classificationChoice(category: DossierCategory, document: FiledDocument) {
  return category === "reglement" || (category === "annexes" && document.extractedMetadata.consultationRules)
    ? { category: "annexes" as const, consultationRules: category === "reglement" }
    : { category };
}
export function savedCategory(document: FiledDocument): DossierCategory {
  return document.detectedCategory === "annexes" && document.extractedMetadata.consultationRules
    ? "reglement" : document.detectedCategory;
}

export function isConsultationRule(doc: DossierDocument) {
  return savedCategory(doc) === "reglement" ||
    (["a_classer", "annexes"].includes(doc.detectedCategory) && doc.extractedMetadata.consultationRules !== false
      && categoryFromName(doc.fileName) === "reglement");
}

export function categoryFromName(fileName: string): DossierCategory | undefined {
  if (isIntakeEmail(fileName)) return "emails";
  const name = fileName.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const matches = ([
    ["reglement", /\b(?:rc|reglement (?:de (?:la )?)?consultation)\b/],
    ["dpgf", /\bdpgf\b/],
    ["cctp", /\bcctp\b/],
    ["bpu_dqe", /\b(?:bpu|dqe)\b/],
    // A generic filename such as Plan-scan.pdf is not evidence that the file is a plan.
    ["plans", /\bplans?\b.*\b(?:rdc|r\s*\d+|ss\d+|plb|cvc|implantation|niveau|coupe|etage)\b/],
  ] as const).filter(([, pattern]) => pattern.test(name));
  return matches.length === 1 ? matches[0][0] : undefined;
}

export function suggestedCategory(document: DossierDocument): DossierCategory | undefined {
  const hint = depositHint(document);
  if (hint) return intakeCoverCategory(hint);
  if (dossierDocumentState(document) !== "awaiting_launch" || document.detectedCategory !== "a_classer"
    || document.classificationSource === "manual" || document.manuallyOverriddenAt) return;
  return categoryFromName(document.fileName);
}
// Eligibility for document tools does not require a human validation.
export function dossierDocumentClassificationState(
  document: DossierDocument,
): "awaiting_launch" | "review" | "valid" | "processing" | "unavailable" {
  if (document.isBeingDeleted || document.uploadStatus !== "uploaded")
    return "unavailable";
  if (document.historicalRetryAvailable) return "review";
  if (isAffaireIntakeDocumentAwaitingLaunch(document)) return "awaiting_launch";
  if (isAffaireIntakeAnalysisStale(document)) return "review";
  if (isAffaireIntakeDocumentProcessing(document)) return "processing";
  if (
    isAffaireIntakeDocumentNeedingReview(document) ||
    document.detectedCategory === "a_classer"
  )
    return "review";
  return "valid";
}
export function dossierDocumentState(document: DossierDocument) {
  const state = dossierDocumentClassificationState(document);
  return state === "valid" && document.classificationSource !== "manual" && !document.manuallyOverriddenAt
    ? "review"
    : state;
}
/** A suggestion for an editable select only. It never replaces a classification or a user's choice. */
export function depositHint(document: DossierDocument) {
  if (dossierDocumentState(document) !== "awaiting_launch" || document.detectedCategory !== "a_classer"
    || document.classificationSource === "manual" || document.manuallyOverriddenAt) return;
  return document.extractedMetadata.coverHint;
}

export function dossierDocumentAiConfidence(document: DossierDocument): number | null {
  if (
    document.classificationSource !== "ai" ||
    document.manuallyOverriddenAt ||
    document.classificationStatus !== "classified" ||
    dossierDocumentClassificationState(document) !== "valid" ||
    !Number.isFinite(document.confidence) ||
    document.confidence < 0 ||
    document.confidence > 1
  ) return null;
  return Math.round(document.confidence * 100);
}
export function canClassifyDossierDocument(document: DossierDocument) {
  const state = dossierDocumentState(document);
  return state === "awaiting_launch" || state === "review" || state === "valid";
}
export function canAnalyzeSelectedDocument(document: DossierDocument) {
  return dossierDocumentState(document) === "awaiting_launch" || canRetryDossierDocument(document);
}

export function canRetryDossierDocument(document: DossierDocument) {
  if (document.historicalRetryAvailable && !document.isBeingDeleted && document.uploadStatus === "uploaded") return true;
  if (isAffaireIntakeReanalysisPending(document) && !isAffaireIntakeAnalysisStale(document)) return false;
  return (
    !document.isBeingDeleted && document.uploadStatus === "uploaded" &&
    (["classified", "ambiguous", "failed"].includes(document.classificationStatus ?? "") ||
      isAffaireIntakeAnalysisStale(document))
  );
}

export function hasPreviousDossierDocumentAnalysis(document: DossierDocument): boolean {
  return Boolean(
    document.analysisLaunched || document.historicalRetryAvailable || document.extractedMetadata.aiCategoryProposal ||
    document.classificationSource === "ai" || document.classificationSource === "heuristic" ||
    document.classificationStatus === "failed" || isAffaireIntakeAnalysisStale(document)
  );
}

export function dossierPreviewFormat(
  document: DossierDocument,
): "pdf" | "image" | "text" | "email" | null {
  if (isIntakeEmail(document.fileName, document.mimeType)) return "email";
  if (isAffaireIntakeCadDocument(document.fileName)) return null;
  const mime = document.mimeType?.split(";")[0].toLowerCase();
  if (
    mime === "application/pdf" ||
    (!mime && /\.pdf$/i.test(document.fileName))
  )
    return "pdf";
  if (["image/png", "image/jpeg", "image/webp"].includes(mime ?? ""))
    return "image";
  if (["text/plain", "text/csv"].includes(mime ?? "")) return "text";
  return null;
}
