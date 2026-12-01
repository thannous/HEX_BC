import { describe, expect, it } from "vitest";

import { createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import { generateAffaireBriefDraft, mergeGeneratedAffaireBriefWithFallback } from "@/lib/affaires/intake-brief-generation";
import { normalizeAffaireBriefDraftFromRows, normalizeAffaireBriefRow } from "@/lib/affaires/intake-brief-store";

const DOC_ALPHA = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const DOC_BETA = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

describe("affaire intake server brief regressions", () => {
  it("keeps every received piece and its identity across lots and after reloading the brief", async () => {
    const project = {
      id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", tenant_id: DOC_ALPHA, user_id: DOC_BETA,
      name: "Dossier fictif", reference: null, client_name: null, is_archived: false,
    };
    const documents = Array.from({ length: 130 }, (_, index) => ({
      id: `cd7d0cf6-37c3-4f98-98c8-${index.toString().padStart(12, "0")}`,
      file_name: index < 2 ? "CCTP.pdf" : `CCTP-${index}.pdf`,
      document_kind: "cctp" as const, confidence: 0.9, issues: [],
      extracted_metadata: createEmptyAffaireIntakeExtractedMetadata(),
    }));
    const generate = (files: typeof documents) => generateAffaireBriefDraft({
      project, uploadId: DOC_ALPHA, documents: files, missingPieces: [],
      ai: { source: "rules_only", run: async () => { throw new Error("Un appel IA a été tenté."); } },
    });
    const first = await generate(documents.slice(0, 42));
    expect(first.receivedPieces).toHaveLength(42);
    const latest = await generate(documents);
    const row = normalizeAffaireBriefRow({
      id: DOC_ALPHA, status: latest.status, summary: latest.summary, project_object: latest.projectObject,
      received_pieces: latest.receivedPieces,
    })!;
    const reloaded = normalizeAffaireBriefDraftFromRows({
      brief: row,
      sources: latest.sources.map((source) => ({
        id: source.sourceDocumentId, tenant_id: project.tenant_id, project_id: project.id,
        brief_id: row.id, created_by: project.user_id, created_at: "",
        block_key: source.blockKey, entry_index: source.entryIndex, source_document_id: source.sourceDocumentId,
        source_file_name: source.sourceFileName, rationale: source.rationale,
      })),
    });
    expect(reloaded.receivedPieces).toEqual(documents.map((document) => `CCTP · ${document.file_name}`));
    expect(reloaded.sources.filter((source) => source.blockKey === "received_pieces")
      .map((source) => [source.entryIndex, source.sourceDocumentId]))
      .toEqual(documents.map((document, index) => [index, document.id]));
  });

  it.each([
    { label: "absent", sourceDocumentIds: [] },
    { label: "invented", sourceDocumentIds: [DOC_BETA] },
  ])("does not substitute fallback sources for $label model attribution", ({ sourceDocumentIds }) => {
    const fallback = {
      summary: { text: "Synthese de repli", sourceDocumentIds: [DOC_ALPHA] },
      projectObject: { text: "Objet de repli", sourceDocumentIds: [DOC_ALPHA] },
      scope: [{ text: "Perimetre de repli", sourceDocumentIds: [DOC_ALPHA] }],
      lots: [], receivedPieces: [], assumptions: [], vigilancePoints: [], missingElements: [],
    };
    const result = mergeGeneratedAffaireBriefWithFallback({
      generated: {
        ...fallback,
        summary: { text: "Affirmation sans preuve", sourceDocumentIds },
        scope: [{ text: "Calorifuge a verifier", sourceDocumentIds }],
      },
      fallback,
      documents: [{
        id: DOC_ALPHA, file_name: "alpha.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
        extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
      }],
    });

    expect(result.summary).toEqual({ text: "Affirmation sans preuve", sourceDocumentIds: [] });
    expect(result.scope).toEqual([{ text: "Calorifuge a verifier", sourceDocumentIds: [] }]);
    expect(result.projectObject.sourceDocumentIds).toEqual([DOC_ALPHA]);
  });

  it("retains only known unique document associations without certifying their content", () => {
    const fallback = {
      summary: { text: "Synthese", sourceDocumentIds: [DOC_ALPHA] },
      projectObject: { text: "Objet", sourceDocumentIds: [DOC_ALPHA] },
      scope: [], lots: [], receivedPieces: [], assumptions: [], vigilancePoints: [], missingElements: [],
    };
    const result = mergeGeneratedAffaireBriefWithFallback({
      generated: { ...fallback, summary: { text: "Association a verifier", sourceDocumentIds: [DOC_BETA, DOC_ALPHA, DOC_ALPHA] } },
      fallback,
      documents: [{
        id: DOC_ALPHA, file_name: "alpha.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
        extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
      }],
    });
    expect(result.summary).toEqual({ text: "Association a verifier", sourceDocumentIds: [DOC_ALPHA] });
  });

  it("filters fallback associations against the same inventory when model text is absent", () => {
    const fallback = {
      summary: { text: "Synthese conservee", sourceDocumentIds: [DOC_BETA] },
      projectObject: { text: "Objet conserve", sourceDocumentIds: [DOC_ALPHA] },
      scope: [{ text: "Perimetre conserve", sourceDocumentIds: [DOC_BETA] }],
      lots: [], receivedPieces: [], assumptions: [], vigilancePoints: [], missingElements: [],
    };
    const result = mergeGeneratedAffaireBriefWithFallback({
      generated: null,
      fallback,
      documents: [{
        id: DOC_ALPHA, file_name: "alpha.pdf", document_kind: "cctp", confidence: 0.9, issues: [],
        extracted_metadata: { projectName: null, clientName: null, deadlineAt: null, detectedLots: [], detectedVariants: [] },
      }],
    });
    expect(result.summary).toEqual({ text: "Synthese conservee", sourceDocumentIds: [] });
    expect(result.scope).toEqual([{ text: "Perimetre conserve", sourceDocumentIds: [] }]);
    expect(result.projectObject.sourceDocumentIds).toEqual([DOC_ALPHA]);
  });

  it("preserves trailing fallback rows when the model returns fewer brief entries", () => {
    const result = mergeGeneratedAffaireBriefWithFallback({
      generated: {
        summary: {
          text: "Synthese AI",
          sourceDocumentIds: [DOC_ALPHA],
        },
        projectObject: {
          text: "Objet AI",
          sourceDocumentIds: [DOC_ALPHA],
        },
        scope: [
          {
            text: "Lot Alpha AI",
            sourceDocumentIds: [DOC_ALPHA],
          },
        ],
        lots: [],
        receivedPieces: [],
        assumptions: [],
        vigilancePoints: [],
        missingElements: [],
      },
      fallback: {
        summary: {
          text: "Synthese fallback",
          sourceDocumentIds: [DOC_ALPHA],
        },
        projectObject: {
          text: "Objet fallback",
          sourceDocumentIds: [DOC_ALPHA],
        },
        scope: [
          {
            text: "Lot Alpha fallback",
            sourceDocumentIds: [DOC_ALPHA],
          },
          {
            text: "Lot Beta fallback",
            sourceDocumentIds: [DOC_BETA],
          },
        ],
        lots: [],
        receivedPieces: [],
        assumptions: [],
        vigilancePoints: [],
        missingElements: [],
      },
      documents: [
        {
          id: DOC_ALPHA,
          file_name: "alpha.pdf",
          document_kind: "plans",
          confidence: 0.9,
          issues: [],
          extracted_metadata: {
            projectName: null,
            clientName: null,
            deadlineAt: null,
            detectedLots: [],
            detectedVariants: [],
          },
        },
        {
          id: DOC_BETA,
          file_name: "beta.pdf",
          document_kind: "cctp",
          confidence: 0.8,
          issues: [],
          extracted_metadata: {
            projectName: null,
            clientName: null,
            deadlineAt: null,
            detectedLots: [],
            detectedVariants: [],
          },
        },
      ],
    });

    expect(result.scope).toEqual([
      {
        text: "Lot Alpha AI",
        sourceDocumentIds: [DOC_ALPHA],
      },
      {
        text: "Lot Beta fallback",
        sourceDocumentIds: [DOC_BETA],
      },
    ]);
  });
});
