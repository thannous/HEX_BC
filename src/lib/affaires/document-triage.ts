import {
  AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS,
  annexUse,
  intakeCoverCategory,
  type AffaireIntakeDocumentKind,
  type DocumentUse,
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
export type DossierCategory = AffaireIntakeDocumentKind | "reglement" | DocumentUse;
export const useLabels = {
  planning: "Planning / Phasage",
  methodology: "Méthodologie / Organisation chantier",
  reference_estimate: "Chiffrage de référence",
} satisfies Record<DocumentUse, string>;
export const dossierLabels = {
  ...AFFAIRE_INTAKE_DOCUMENT_KIND_LABELS, reglement: "RC · Règlement de consultation", ...useLabels,
};

export const categoryPurpose = {
  a_classer: "Choisissez une catégorie selon le rôle de la pièce dans cette affaire.",
  reglement: "Vérifiez la date de remise, la limite des questions et les livrables.",
  dpgf: "Le cadre de prix du client sert à préparer les postes à chiffrer.",
  plans: "Choisissez le type de vue pour distinguer les mesures des contrôles.",
  cctp: "Le cahier des charges précise les prestations et les prescriptions techniques.",
  bpu_dqe: "Consultez les prix unitaires ou les quantités indiquées par le client.",
  emails: "Retrouvez la demande du client et les précisions à vérifier dans le brief.",
  annexes: "Utilisez cette catégorie pour les compléments sans rôle plus précis.",
  commercial_quote: "Offre commerciale à étudier. Pour comparer avec un ancien devis, choisissez Chiffrage de référence.",
  accepted_quote: "Réservé au devis accepté par le client, dont vous pouvez reprendre les postes.",
  planning: "Repérez les dates, les zones et les chevauchements de travaux. Ces dates ne fixent pas la remise de l'offre.",
  methodology: "Vérifiez les accès, les moyens de levage et les contraintes de pose avant de chiffrer.",
  reference_estimate: "Comparez les prix et les prestations d'un ancien devis. Aucun prix, lot ou métré n'est repris automatiquement.",
} satisfies Record<DossierCategory, string>;

export function isDocumentUse(category: DossierCategory): category is DocumentUse {
  return Object.hasOwn(useLabels, category);
}
type FiledDocument = Pick<DossierDocument, "detectedCategory" | "extractedMetadata">;
export function classificationChoice(category: DossierCategory, document: FiledDocument) {
  if (isDocumentUse(category)) return { category: "annexes" as const, documentUse: category };
  return category === "reglement" || (category === "annexes" && document.extractedMetadata.consultationRules)
    ? { category: "annexes" as const, consultationRules: category === "reglement" }
    : { category };
}
export function savedCategory(document: FiledDocument): DossierCategory {
  const { detectedCategory: kind, extractedMetadata: metadata } = document;
  return annexUse(kind, metadata.documentUse) ?? (kind === "annexes" && metadata.consultationRules ? "reglement" : kind);
}

export function isConsultationRule(doc: DossierDocument) {
  return savedCategory(doc) === "reglement" ||
    (["a_classer", "annexes"].includes(savedCategory(doc)) && doc.extractedMetadata.consultationRules !== false
      && categoryFromName(doc.fileName) === "reglement");
}

export function categoryFromName(fileName: string): DossierCategory | undefined {
  if (isIntakeEmail(fileName)) return "emails";
  const name = fileName.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ");
  const matches = ([
    ["reglement", /\b(?:rc|reglement (?:de (?:la )?)?consultation)\b/],
    ["planning", /\b(?:planning|phasage|calendrier (?:des? )?(?:travaux|chantier|execution))\b/],
    ["methodology", /\b(?:methodologie|mode operatoire|organisation (?:du |de )?chantier)\b/],
    ["reference_estimate", /\b(?:(?:devis|chiffrage) (?:de reference|historique|anterieur)|ancien (?:devis|chiffrage))\b/],
    ["dpgf", /\bdpgf\b/],
    ["cctp", /\bcctp\b/],
    ["bpu_dqe", /\b(?:bpu|dqe)\b/],
    // A generic filename such as Plan-scan.pdf is not evidence that the file is a plan.
    ["plans", /\bplans?\b.*\b(?:rdc|r\s*\d+|ss\d+|plb|cvc|implantation|niveau|coupe|etage)\b/],
  ] as const).filter(([, pattern]) => pattern.test(name));
  return matches.length === 1 ? matches[0][0] : undefined;
}

export function proposedCategory(category: AffaireIntakeDocumentKind, nature?: string | null): DossierCategory {
  const role = category === "annexes" && nature ? categoryFromName(nature) : undefined;
  return role && isDocumentUse(role) ? role : category;
}

/** A person chose or confirmed the category. */
export function isManuallyClassified(document: Pick<DossierDocument, "classificationSource" | "manuallyOverriddenAt">) {
  return document.classificationSource === "manual" || Boolean(document.manuallyOverriddenAt);
}

export function suggestedCategory(document: DossierDocument): DossierCategory | undefined {
  if (isManuallyClassified(document)) return;
  const state = dossierDocumentState(document);
  if (state === "review" && savedCategory(document) === "annexes") {
    const role = proposedCategory("annexes", document.extractedMetadata.documentNature || document.fileName);
    return role === "annexes" ? undefined : role;
  }
  if (state !== "awaiting_launch" || document.detectedCategory !== "a_classer") return;
  const hint = document.extractedMetadata.coverHint;
  const named = categoryFromName(document.fileName);
  // A cover can establish that a file is a quote, but not how it will be used.
  if (hint === "commercial_quote" && named === "reference_estimate") return named;
  return hint ? intakeCoverCategory(hint) : named;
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
  return state === "valid" && !isManuallyClassified(document) ? "review" : state;
}
/** A suggestion for an editable select only. It never replaces a classification or a user's choice. */
export function depositHint(document: DossierDocument) {
  if (dossierDocumentState(document) !== "awaiting_launch" || document.detectedCategory !== "a_classer"
    || isManuallyClassified(document)) return;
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
    document.extractedMetadata.mailFindings || document.extractedMetadata.contentReading?.status === "failed" ||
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
