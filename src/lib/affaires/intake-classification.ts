import { MailReadError } from "@/lib/email/message";
import { mailFindings, mailSuggestionsSchema } from "./intake-mail";
import { IntakeAiBudgetStopped, IntakeAiLedgerError, intakeMayUsePlanWithoutBatch, type IntakeAiRunner } from "@/lib/affaires/intake-ai-server";
import { INTAKE_PROFILE_KEY_ERROR, INTAKE_PROFILE_KEY_NEEDS_LAUNCH, type IntakeAiReceipt } from "@/lib/affaires/intake-ai-settings";
import { isApiKeyError } from "@/lib/ai/access/api-key-errors";
import { AffaireIntakeLeaseUnavailableError } from "@/lib/workflows/affaire-intake-lifecycle";
import { LocalChatGptConnectionWithdrawnError } from "@/lib/ai/chatgpt-sign-in-errors";
import { IntakePayerAccessLost } from "@/lib/affaires/intake-payer-server";
import { PowerPointReadError } from "./intake-powerpoint";
import { buildClassificationFilePayload, type ClassificationPayload } from "@/lib/affaires/intake-file-payload";
import type { IntakeAnalysisFailure } from "@/lib/affaires/intake-analysis-feedback";
import { WordReadError, isWordFile } from "@/lib/affaires/intake-word-reader";
import { AFFAIRE_INTAKE_CLASSIFICATION_PROMPT_VERSION, buildClassificationPrompt } from "@/lib/affaires/intake-classification-prompt";
import { withAffaireAiCategoryProposal } from "@/lib/affaires/intake-reanalysis";
import { isChatGptResponseTimeout } from "@/lib/ai/chatgpt-local-inference";
import { callStructuredAi } from "@/lib/ai/structured-ai";
import { StructuredAiError, structuredAiFailureMessage } from "@/lib/ai/structured-ai-diagnostic";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { classifyAutonomousAffaireDocument, isIntakeDecisionsSelected } from "@/lib/affaires/intake-decisions";
import type { ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import {
  isAffaireIntakeCadDocument,
  isIntakeEmail,
  LEGACY_PPT_NOTICE,
  powerPointFormat,
  affaireIntakeClassificationAiResultSchema,
  getHeuristicAffaireDocumentClassification,
  intakeCoverCategory,
  mergeAffaireDocumentClassificationWithHeuristic,
  type AffaireIntakeClassificationResult,
  type AffaireIntakeClassificationSource,
  type AffaireIntakeExtractedMetadata,
} from "@/lib/affaires/intake";
import { addIssue } from "@/lib/affaires/intake-rows";
import { inspectDrawing } from "./drawing-evidence";
import { canBeCommercialQuote, conflictsWithQuoteNature, hasCommercialQuoteCover, namesCommercialQuote } from "./intake-commercial-quote";

// A drawing can require a long streamed answer. Stay within the plan adapter's
// three-minute ceiling without changing the personal key's own timeout.
const VISUAL_CLASSIFICATION_TIMEOUT_MS = 180_000;

export function getSafeProviderErrorCode(error: unknown) {
  if (error instanceof StructuredAiError || isApiKeyError(error)) return error.code;
  return error instanceof TakeoffError && Object.values(TakeoffErrorCode).some((code) => code === error.code)
    ? error.code
    : "PROVIDER_ERROR";
}

type ClassificationInput = {
  fileName: string;
  mimeType: string;
  bytes: ArrayBuffer;
  readScans?: boolean;
  beforeProviderCall?: () => Promise<void>;
  aiOwner?: ChatGptOwner | null;
  ai?: IntakeAiRunner;
  decisionsContext?: { owner: ChatGptOwner; projectId: string; documentId: string; sourceVersion: string };
  existingMetadata?: AffaireIntakeExtractedMetadata;
};

type Classification = {
  result: AffaireIntakeClassificationResult;
  source: AffaireIntakeClassificationSource;
  analysisSucceeded?: boolean;
  receipt?: IntakeAiReceipt;
  analysisFailure?: IntakeAnalysisFailure;
};

export async function classifyAffaireIntakeDocument(input: ClassificationInput): Promise<Classification> {
  const classification = await classifyWithLocalChecks(input);
  const { result, analysisSucceeded, analysisFailure, receipt } = classification;
  const metadata = result.extractedMetadata;
  const mail = isIntakeEmail(input.fileName, input.mimeType) && metadata.mailFindings !== undefined;
  const limited = metadata.drawingPartial || result.issues.some(issue => /lecture limitée/i.test(issue)) ||
    (!mail && (receipt?.source === "decisions" || input.readScans === false ||
      /\.(?:docx?|xlsx?|pptx)$/i.test(input.fileName) || (/\.(?:txt|csv)$/i.test(input.fileName) && input.bytes.byteLength > 12000)));
  const status = analysisFailure ? "failed" : mail || analysisSucceeded ? limited ? "partial" : "completed"
    : metadata.presentation || metadata.drawingNotes?.length ? "partial" : "unread";
  result.extractedMetadata = { ...metadata, contentReading: {
    status, ...(/^[a-f0-9]{64}$/.test(input.decisionsContext?.sourceVersion ?? "") && { sourceSha256: input.decisionsContext?.sourceVersion }),
  } };
  return classification;
}

async function classifyWithLocalChecks(input: ClassificationInput): Promise<Classification> {
  let cover: string | undefined;
  const email = isIntakeEmail(input.fileName, input.mimeType);
  const classified = await classifyDocument({ ...input, mimeType: email ? "message/rfc822" : input.mimeType, onPdfCover: text => { cover = text; } });
  const { result } = classified;
  if (email) {
    // The carrier remains a mail even when its text mentions a drawing or an offer.
    result.documentKind = "emails";
    result.extractedMetadata.deadlineAt = null;
    delete result.extractedMetadata.drawingNotes;
    if (result.extractedMetadata.aiCategoryProposal) result.extractedMetadata.aiCategoryProposal.category = "emails";
    return classified;
  }
  const pdf = input.mimeType.split(";")[0].trim().toLowerCase() === "application/pdf";
  const weakFallback = classified.source === "heuristic" && result.documentKind === "annexes" && result.confidence < 0.5;
  const inspectViews = pdf && (result.documentKind === "plans" || weakFallback);
  // A file named after a drawing may still be a quotation for that drawing.
  const checkOffer = canBeCommercialQuote(result.documentKind) || (inspectViews && classified.source === "heuristic");
  if (!inspectViews && !checkOffer) return classified;

  // Share the first page with the cover check. The text-only and Decisions paths may already have it.
  const sample = pdf && (inspectViews || cover === undefined) ? await readLocalPages(input.bytes, inspectViews) : null;
  cover ??= sample?.pages.find(page => page.page === 1)?.text;
  const fromCover = hasCommercialQuoteCover(cover ?? "");
  const nature = result.extractedMetadata.documentNature;
  const decisions = classified.receipt?.source === "decisions";
  const fromNature = classified.source === "ai" && !decisions && nature && namesCommercialQuote(nature) && !conflictsWithQuoteNature(cover ?? "");
  if (checkOffer && (fromCover || fromNature)) return commercialQuote(classified, fromCover);
  if (!inspectViews) return classified;

  const drawing = inspectDrawing({
    fileName: input.fileName, nature, pages: sample?.pages ?? [], pageCount: sample?.pageCount,
    // Rules start from the notes of an earlier reading of the same bytes.
    notes: (classified.analysisSucceeded && !decisions) || input.ai?.source === "rules_only"
      ? result.extractedMetadata.drawingNotes : undefined,
    manual: input.existingMetadata?.drawingView,
  });
  if (weakFallback) {
    if (!drawing.drawingView.pages?.length) return classified;
    result.documentKind = "plans";
    result.confidence = 0.6;
    result.issues = [
      ...(classified.analysisFailure ? [`Analyse IA : ${classified.analysisFailure.message}`] : []),
      "Titre de plan repéré dans le PDF. Vérifiez le type de vue.",
    ];
  }
  result.extractedMetadata = { ...result.extractedMetadata, ...drawing };
  return classified;
}

async function readLocalPages(bytes: ArrayBuffer, inspectViews: boolean) {
  try {
    const { renderPdfPages } = await import("@/lib/pdf/page-render-server");
    return await renderPdfPages(bytes, inspectViews ? {
      pages: Array.from({ length: 12 }, (_, i) => i + 1), maxTextCharsPerPage: 32000, maxTotalTextChars: 128000, image: null,
    } : { pages: [1], image: null, maxTextCharsPerPage: 6000 });
  } catch {
    // An unreadable PDF must not discard a successful image analysis.
    return null;
  }
}

function commercialQuote(classified: Classification, fromCover: boolean): Classification {
  const { result } = classified;
  // Don't transfer a provider's DPGF confidence or proposal to a local correction.
  const metadata = { ...result.extractedMetadata, documentNature: "Proposition commerciale" };
  delete metadata.aiCategoryProposal;
  return {
    ...classified,
    source: "heuristic",
    result: {
      documentKind: "commercial_quote", confidence: Math.min(result.confidence, 0.64),
      extractedMetadata: metadata,
      issues: [fromCover ? "La couverture identifie une offre commerciale. Vérifiez si le client l’a acceptée."
        : "La nature du document indique un devis. Vérifiez si le client l’a accepté.",
        ...result.issues.filter(issue => !issue.startsWith("Decisions propose") && !issue.includes("signal principal"))].slice(0, 10),
    },
  };
}

async function classifyDocument(input: ClassificationInput & { onPdfCover: (text: string) => void }): Promise<Classification> {
  const heuristicResult = getHeuristicAffaireDocumentClassification({
    fileName: input.fileName,
    mimeType: input.mimeType,
  });
  const email = isIntakeEmail(input.fileName, input.mimeType);
  if (!email && input.existingMetadata) heuristicResult.extractedMetadata = input.existingMetadata;
  // A local title can correct a misleading filename. Never treat it as a confirmed classification.
  const hint = input.existingMetadata?.coverHint;
  if (hint && intakeCoverCategory(hint) !== heuristicResult.documentKind && input.mimeType === "application/pdf") {
    heuristicResult.documentKind = intakeCoverCategory(hint);
    heuristicResult.confidence = 0.6;
    heuristicResult.issues = ["Catégorie proposée d’après la première page du PDF. Vérifiez le titre."];
  }

  if (isAffaireIntakeCadDocument(input.fileName)) return { result: heuristicResult, source: "heuristic",
    analysisFailure: { code: "UNSUPPORTED_FORMAT", message: "Ce format CAO/BIM n’est pas lisible par l’IA. Ajoutez un export PDF pour les plans.", scope: "document" } };

  const format = powerPointFormat(input.fileName);
  if (format === "ppt") return {
    result: { ...heuristicResult, issues: [LEGACY_PPT_NOTICE] }, source: "heuristic",
    analysisFailure: { code: "UNSUPPORTED_FORMAT", message: LEGACY_PPT_NOTICE, scope: "document" },
  };

  let filePayload: ClassificationPayload | null = null;
  let payloadFailure: IntakeAnalysisFailure | undefined;

  try {
    if (format === "pptx") {
      filePayload = await buildClassificationFilePayload({ ...input, readScans: input.readScans !== false && input.ai?.source !== "rules_only" });
    } else if (email || !isIntakeDecisionsSelected() || isWordFile(input.fileName, input.mimeType)) {
      filePayload = await buildClassificationFilePayload(input);
    }
  } catch (error) {
    const known = error instanceof MailReadError || error instanceof WordReadError || error instanceof PowerPointReadError;
    payloadFailure = { code: known ? error.code : "DOCUMENT_UNREADABLE",
      message: known ? error.message : "Le fichier est illisible, protégé ou dépasse les limites d’analyse. Réenregistrez-le puis relancez.", scope: "document" };
    console.error("Failed to build affaire intake classification payload", {
      error_code: "CLASSIFICATION_PAYLOAD_ERROR",
    });
  }

  const mailText = filePayload?.mailText;
  if (mailText) {
    const { findings, issues } = mailFindings(mailText);
    heuristicResult.extractedMetadata.mailFindings = findings;
    heuristicResult.issues = [...(filePayload?.issues ?? []), ...issues];
  }
  const deck = filePayload?.deck;
  if (deck) {
    // Replace any earlier reading (including observations from another Drive revision).
    heuristicResult.extractedMetadata = { ...heuristicResult.extractedMetadata, presentation: deck.presentation };
    heuristicResult.issues = [...deck.issues, ...heuristicResult.issues];
  }
  if (isIntakeDecisionsSelected() && !payloadFailure) {
    const classified = await classifyAutonomousAffaireDocument({ ...input, heuristicResult,
    presentationEvidence: deck && {
      text: deck.text, images: deck.images, issues: deck.issues,
      sampledPages: deck.presentation.slides.map(slide => slide.number), pageCount: deck.presentation.count,
    },
    readLocalText: async () => {
      const payload = filePayload ?? await buildClassificationFilePayload(input);
      return payload?.mimeType.startsWith("text/") ? Buffer.from(payload.data, "base64").toString("utf8") : undefined;
    },
    });
    classified.result.issues = [...new Set([...(filePayload?.issues ?? []), ...classified.result.issues])].slice(0, 10);
    return classified.source === "ai" ? { ...classified, result: withAffaireAiCategoryProposal(classified.result, new Date().toISOString()), analysisSucceeded: true }
      : { ...classified, analysisFailure: classified.analysisFailure ?? { code: "AI_UNAVAILABLE", message: classified.result.issues.find(issue => issue.startsWith("Analyse IA :")) ?? "Le fournisseur IA n’a pas pu analyser cette pièce.", scope: "provider" } };
  }

  if (input.ai?.source === "rules_only" && !((format || email) && payloadFailure)) return { result: heuristicResult, source: "heuristic" };

  if (!filePayload) {
    return {
      result: {
        ...heuristicResult,
        issues: addIssue(
          heuristicResult.issues,
          payloadFailure?.message ?? "Analyse IA indisponible pour ce format, classement heuristique applique."
        ),
      },
      source: "heuristic",
      analysisFailure: payloadFailure ?? { code: "UNSUPPORTED_FORMAT", message: "Ce format ne peut pas être lu par l’IA. Utilisez un export PDF ou texte.", scope: "document" },
    };
  }

  // Without a batch the key is never spent: a key default keeps the rules-only classification.
  if (!input.ai && !await intakeMayUsePlanWithoutBatch(input.aiOwner)) {
    return {
      result: { ...heuristicResult, issues: addIssue(heuristicResult.issues, INTAKE_PROFILE_KEY_NEEDS_LAUNCH) },
      source: "heuristic",
      analysisFailure: { code: INTAKE_PROFILE_KEY_ERROR, message: INTAKE_PROFILE_KEY_NEEDS_LAUNCH, scope: "provider" },
    };
  }

  await input.beforeProviderCall?.();

  const onPlan = !input.ai || input.ai.source === "chatgpt_plan";
  const files = [{ mimeType: filePayload.mimeType, data: filePayload.data }, ...(deck?.images ?? [])];
  const visual = files.some(file => file.mimeType === "application/pdf" || file.mimeType.startsWith("image/"));
  try {
    const options = {
      prompt: buildClassificationPrompt({
        fileName: input.fileName,
        mimeType: input.mimeType,
      }),
      schema: mailText ? affaireIntakeClassificationAiResultSchema.extend({ mailFindings: mailSuggestionsSchema })
        : affaireIntakeClassificationAiResultSchema,
      files,
      ...(onPlan && visual ? { timeoutMs: VISUAL_CLASSIFICATION_TIMEOUT_MS } : {}),
      beforeSend: input.beforeProviderCall,
      context: { promptVersion: AFFAIRE_INTAKE_CLASSIFICATION_PROMPT_VERSION },
    };
    const answer = input.ai ? await input.ai.run("classification", options) : await callStructuredAi(options, input.aiOwner);

    const mergedResult = mergeAffaireDocumentClassificationWithHeuristic({
      aiResult: answer.data,
      heuristicResult,
    });
    if (mailText) {
      const proposed = mailSuggestionsSchema.safeParse("mailFindings" in answer.data ? answer.data.mailFindings : []);
      const { findings, issues } = mailFindings(mailText, proposed.success ? proposed.data : []);
      mergedResult.extractedMetadata.mailFindings = findings;
      mergedResult.issues = [...issues, ...mergedResult.issues];
      // Only metadata belongs to the persisted classification.
      if ("mailFindings" in mergedResult) delete mergedResult.mailFindings;
    }
    if (deck) {
      // Only accept references to slides actually included in this request.
      const notes = mergedResult.extractedMetadata.drawingNotes ?? [];
      mergedResult.extractedMetadata = { ...mergedResult.extractedMetadata, presentation: {
        ...deck.presentation,
        slides: deck.presentation.slides.map(slide => ({
          ...slide, observations: notes.filter(note => note.page === slide.number).map(note => note.text),
        })),
      } };
      delete mergedResult.extractedMetadata.drawingNotes;
    }
    const source =
      mergedResult.documentKind === answer.data.documentKind ? "ai" : "heuristic";

    return {
      result: withAffaireAiCategoryProposal({ ...mergedResult, issues: [...(filePayload.issues ?? []), ...mergedResult.issues].slice(0, 10) }, new Date().toISOString()),
      source,
      analysisSucceeded: true,
      ...("receipt" in answer ? { receipt: answer.receipt } : answer.model
        ? { receipt: { source: "chatgpt_plan", model: answer.model, reasoningEffort: answer.reasoningEffort ?? null } } : {}),
    };
  } catch (error) {
    if (error instanceof IntakePayerAccessLost || error instanceof AffaireIntakeLeaseUnavailableError || error instanceof IntakeAiBudgetStopped ||
        error instanceof IntakeAiLedgerError || ((input.ai || input.aiOwner?.connection) && error instanceof LocalChatGptConnectionWithdrawnError)) throw error;
    const timedOut = onPlan && isChatGptResponseTimeout(error);
    const code = timedOut ? "AI_TIMEOUT" : getSafeProviderErrorCode(error);
    console.error("Affaire intake AI classification failed", {
      error_code: code,
      ...(error instanceof StructuredAiError && error.providerStatus ? { provider_status: error.providerStatus } : {}),
    });

    const message = timedOut
      ? "Le délai d'analyse de cette pièce est dépassé. Relancez cette pièce seule."
      : isApiKeyError(error) ? error.message : structuredAiFailureMessage(error);
    return {
      result: {
        ...heuristicResult,
        issues: addIssue(timedOut ? heuristicResult.issues : addIssue(heuristicResult.issues,
          "Classification heuristique retenue car l'analyse IA a echoue."), `Analyse IA : ${message}`),
      },
      source: "heuristic",
      analysisFailure: { code, message, scope: timedOut ? "document" : "provider" },
    };
  }
}
