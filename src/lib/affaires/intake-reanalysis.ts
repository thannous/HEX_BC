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

/** A new extraction must not turn an explicit human category back into an AI proposal. */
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
  // Rules do not read most pieces. A reading made before them still holds for the same bytes, and only for them.
  if (input.rulesApplied && reading.contentReading?.status === "unread") {
    const earlier = previous.contentReading;
    const { sourceSha256 } = reading.contentReading;
    if (sourceSha256 && earlier?.sourceSha256 === sourceSha256 && earlier.status !== "failed") metadata.contentReading = earlier;
    // Only the cover of a quote gives these rules a nature of their own.
    else Object.assign(metadata, createEmptyAffaireIntakeExtractedMetadata(), { documentNature: localQuote ? reading.documentNature : undefined });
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
