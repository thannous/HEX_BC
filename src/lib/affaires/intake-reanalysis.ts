import {
  AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE,
  createEmptyAffaireIntakeExtractedMetadata,
  intakeDocumentSourceMetadata,
  type AffaireIntakeClassificationResult,
  type AffaireIntakeClassificationSource,
  type AffaireIntakeDocumentKind,
  type AffaireIntakeExtractedMetadata,
} from "@/lib/affaires/intake";

import { dossierLabels, proposedCategory, savedCategory } from "./document-triage";

export function withAffaireAiCategoryProposal(result: AffaireIntakeClassificationResult, now: string) {
  return { ...result, extractedMetadata: { ...result.extractedMetadata, aiCategoryProposal: {
    category: result.documentKind, confidence: result.confidence, analyzedAt: now,
    nature: result.extractedMetadata.documentNature ?? null,
  } } };
}

/**
 * What the rules start from. They read little: on the same bytes, all that an earlier reading gave still holds. On any
 * other bytes, only what no reading gave: the source and the member's choices. The scales a member confirmed carry the
 * identity of their own file. An old or failed reading does not say which bytes the facts come from: `sameFile` does.
 */
export function factsBeforeRules(previous: AffaireIntakeExtractedMetadata, sourceSha256: string, sameFile: boolean): AffaireIntakeExtractedMetadata {
  const { contentReading: earlier, drawingView: view } = previous;
  if (earlier?.sourceSha256 && earlier.status !== "failed" ? earlier.sourceSha256 === sourceSha256 : sameFile) return previous;
  return {
    ...createEmptyAffaireIntakeExtractedMetadata(), ...intakeDocumentSourceMetadata(previous),
    ...((view?.manual || view?.scaleSheets) && { drawingView: { kind: view.kind,
      ...(view.manual && { manual: view.manual }), ...(view.scaleSheets && { scaleSheets: view.scaleSheets }) } }),
  };
}

/** A new extraction must not turn an explicit human category back into an AI proposal. When the rules apply, the metadata
 * of `document` are the ones they started from (`factsBeforeRules`). */
export function buildAffaireIntakeReanalysisUpdate(input: {
  document: { document_kind: AffaireIntakeDocumentKind; extracted_metadata: AffaireIntakeExtractedMetadata };
  preserveManualClassification: boolean;
  rulesApplied?: boolean;
  preservePlan?: boolean;
  classification: { result: AffaireIntakeClassificationResult; source: AffaireIntakeClassificationSource; analysisSucceeded?: boolean };
  now: string;
}) {
  const { document, classification, preserveManualClassification } = input;
  const analysisSucceeded = classification.analysisSucceeded ?? classification.source === "ai";
  const previous = document.extracted_metadata;
  const reading = classification.result.extractedMetadata;
  const preserveView = (previous.drawingView?.manual || previous.drawingView?.scaleSheets) && !reading.drawingView;
  const preserveEvidence = previous.drawingView && (preserveView ||
    (reading.drawingPartial && !reading.drawingNotes?.length && !reading.drawingView?.pages?.length));
  const drawing = preserveEvidence ? {
    drawingView: previous.drawingView, drawingNotes: previous.drawingNotes, drawingPartial: true,
  } : reading.drawingView ? {
    drawingView: { ...reading.drawingView,
      ...(previous.drawingView?.manual && { manual: true as const, kind: previous.drawingView.kind }),
      ...(previous.drawingView?.scaleSheets && { scaleSheets: previous.drawingView.scaleSheets }),
    },
    drawingNotes: reading.drawingNotes, drawingPartial: reading.drawingPartial,
  } : {};
  const localQuote = classification.source === "heuristic" && classification.result.documentKind === "commercial_quote";
  const metadata = localQuote || input.rulesApplied ? { ...reading }
    : withAffaireAiCategoryProposal(classification.result, input.now).extractedMetadata;
  // Rules can start with the previous metadata. A proposal from the old version no longer applies.
  if (input.rulesApplied) delete metadata.aiCategoryProposal;
  // They read a mail in full, but not what the AI saw in a drawing or on the slides: its reading stands.
  if (input.rulesApplied && !reading.mailFindings && previous.contentReading?.status !== "unread") {
    if (previous.contentReading && previous.contentReading.status !== "failed") metadata.contentReading = previous.contentReading;
    if (previous.presentation) metadata.presentation = previous.presentation;
  }
  const resultIssues = classification.result.issues.filter(issue => issue !== AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE);
  const keepCategory = preserveManualClassification || input.preservePlan;
  const status = keepCategory && document.document_kind !== "a_classer" ? "classified" : "ambiguous";
  const origin = input.rulesApplied ? "Règles du dossier" : localQuote ? "Vérification locale" : "Analyse IA relancée";
  const kept = preserveManualClassification ? "Classement manuel" : "Classement du plan";
  const manualNotice = analysisSucceeded || input.rulesApplied
    ? `${origin} : catégorie proposée « ${dossierLabels[proposedCategory(classification.result.documentKind, reading.documentNature)]} ». ${kept} « ${dossierLabels[savedCategory({ detectedCategory: document.document_kind, extractedMetadata: previous })]} » conservé.`
    : preserveManualClassification ? "L’analyse IA n’a pas abouti. Le classement manuel et les informations précédentes sont conservés."
    : "La relecture n’a pas abouti. Le plan conserve son classement précédent.";
  const issues = keepCategory ? [manualNotice, ...resultIssues].slice(0, 10) : resultIssues;
  return {
    analysisSucceeded,
    values: {
      classification_status: status,
      ...(!keepCategory ? {
        document_kind: classification.result.documentKind,
        ...(classification.result.documentKind !== document.document_kind ? { document_priority: "secondary" as const } : {}),
        confidence: classification.result.confidence, classification_source: classification.source,
        classified_at: input.now,
      } : {}),
      issues,
      extracted_metadata: analysisSucceeded || input.rulesApplied || (localQuote && !preserveManualClassification)
        ? { ...metadata, ...intakeDocumentSourceMetadata(previous), ...drawing }
        : { ...previous, ...drawing, contentReading: reading.contentReading },
    },
  };
}
