import { PDFDocument } from "pdf-lib";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createEmptyAffaireIntakeExtractedMetadata, deriveAffaireIntakeClassificationStatus,
  getHeuristicAffaireDocumentClassification, intakeAiDocumentKindSchema, isAffaireIntakePrimaryEligibleKind,
} from "./intake";
import { classifyAffaireIntakeDocument } from "./intake-classification";
import { hasCommercialQuoteCover } from "./intake-commercial-quote";
import { buildAffaireIntakeReanalysisUpdate } from "./intake-reanalysis";

const offer = "PROPOSITION COMMERCIALE\nClient fictif\nINFORMATIONS DE L’OFFRE\nRéférence devis Q-42";
const prices = "DPGF - Décomposition du prix global et forfaitaire\nDésignation Qté PU HT Total HT";
const receipt = { source: "chatgpt_plan", model: "fixture", reasoningEffort: null };
const facts = { ...createEmptyAffaireIntakeExtractedMetadata(), clientName: "Client fictif" };

async function sample(cover: string, detail = prices, documentNature: string | null = null) {
  const pdf = await PDFDocument.create();
  for (const text of [cover, detail]) pdf.addPage().drawText(text, { x: 40, y: 680, size: 12 });
  const data = { documentKind: "dpgf", confidence: 0.86, issues: [], extractedMetadata: { ...facts, documentNature } };
  return {
    fileName: "Lot_42_V2.pdf", mimeType: "application/pdf", bytes: Uint8Array.from(await pdf.save()).buffer,
    ai: { source: "chatgpt_plan" as const, run: vi.fn().mockResolvedValue({ data, receipt }) },
  };
}

beforeEach(() => { vi.stubEnv("MERGEONE_INTAKE_DECISIONS", "0"); });
afterEach(() => { vi.unstubAllEnvs(); });

it.each(["Lot_01_implantation.pdf", "schema.pdf", "Synoptique.pdf"])("respects an explicit offer cover despite the view hint %s", async fileName => {
  const input = await sample(offer);
  const classification = await classifyAffaireIntakeDocument({ ...input, fileName, ai: { ...input.ai, source: "rules_only" } });
  expect(input.ai.run).not.toHaveBeenCalled();
  expect(classification.result.documentKind).toBe("commercial_quote");
  expect(classification.result.extractedMetadata.drawingView).toBeUndefined();
});

it.each([true, false])("prefers the commercial cover over an 86%% DPGF guess and a price table (scans %s)", async readScans => {
  const input = await sample(offer);
  const classification = await classifyAffaireIntakeDocument({ ...input, readScans });
  expect(input.ai.run).toHaveBeenCalledTimes(1);
  expect(classification).toMatchObject({ receipt, source: "heuristic", analysisSucceeded: true, result: {
    documentKind: "commercial_quote", extractedMetadata: { documentNature: "Proposition commerciale", clientName: facts.clientName },
  } });
  expect(deriveAffaireIntakeClassificationStatus(classification.result)).toBe("ambiguous");
  expect(classification.result.extractedMetadata.aiCategoryProposal).toBeUndefined();
  expect(isAffaireIntakePrimaryEligibleKind(classification.result.documentKind)).toBe(false);
  for (const preserveManualClassification of [true, false]) {
    const { values } = buildAffaireIntakeReanalysisUpdate({
      classification, preserveManualClassification, now: "2026-01-02T00:00:00Z",
      document: { document_kind: preserveManualClassification ? "accepted_quote" : "dpgf", extracted_metadata: facts },
    });
    expect(values.document_kind).toBe(preserveManualClassification ? undefined : "commercial_quote");
    expect(values.document_priority).toBe(preserveManualClassification ? undefined : "secondary");
    if (preserveManualClassification) expect(values.issues[0]).toContain("Vérification locale");
    expect(values.extracted_metadata.aiCategoryProposal).toBeUndefined();
  }
});

it("recognises the cover without spending an AI call or assuming acceptance", async () => {
  const input = await sample(offer);
  const result = await classifyAffaireIntakeDocument({ ...input, ai: { ...input.ai, source: "rules_only" } });
  expect(input.ai.run).not.toHaveBeenCalled();
  expect(result.result.documentKind).toBe("commercial_quote");
  expect(intakeAiDocumentKindSchema.safeParse("accepted_quote").success).toBe(false);
  expect(intakeAiDocumentKindSchema.safeParse("commercial_quote").success).toBe(true);
});

it("can use a scan's explicit nature without overriding a price schedule title", async () => {
  const scan = await classifyAffaireIntakeDocument(await sample("", prices, "Proposition commerciale"));
  expect(scan.result.documentKind).toBe("commercial_quote");
  const schedule = await classifyAffaireIntakeDocument(await sample(prices + "\n" + offer, prices, "Devis"));
  expect(schedule).toMatchObject({ source: "ai", result: { documentKind: "dpgf", confidence: 0.86 } });
});

it("never combines signals from separate pages", async () => {
  const input = await sample("Offre de prix", "Référence devis Q-01\n" + prices);
  expect((await classifyAffaireIntakeDocument({ ...input, readScans: false })).result.documentKind).toBe("dpgf");
});

it("recognises three independent fields when a PDF emits the cover title after its details", async () => {
  const details = "Pièce de référence du lot fictif. ".repeat(70);
  const reverse = details + "Référence devis Q-42\nINFORMATIONS DE L’OFFRE\nPROPOSITION COMMERCIALE";
  expect(hasCommercialQuoteCover(reverse)).toBe(true);
  expect(hasCommercialQuoteCover(details + "Référence devis Q-42\nPROPOSITION COMMERCIALE")).toBe(false);
  expect(hasCommercialQuoteCover("DPGF\n" + reverse)).toBe(false);
  expect(hasCommercialQuoteCover("Règlement de consultation\n" + reverse)).toBe(false);
  expect(hasCommercialQuoteCover(reverse + "\nBordereau des prix unitaires")).toBe(false);
  expect(hasCommercialQuoteCover(reverse + "\nDemande de devis")).toBe(false);
  const input = await sample(reverse);
  expect((await classifyAffaireIntakeDocument(input)).result.documentKind).toBe("commercial_quote");
});

it.each([
  ["Offre commerciale - Réf. devis A", true],
  ["Devis n° 12 - Destinataire - Valable jusqu'au 10/05", true],
  ["BPU - fournir une offre commerciale avec la référence du devis", false],
  ["Devis quantitatif estimatif - Informations de l'offre - client", false],
  ["Joindre une proposition commerciale", false],
  ["Règlement de consultation - joindre une proposition commerciale avec durée de validité", false],
  ["Fournir une offre de prix avec une référence devis", false],
  ["Référence devis du sous-traitant", false],
])("checks independent cover clues for %s", (text, expected) => {
  expect(hasCommercialQuoteCover(text)).toBe(expected);
});

it.each([
  ["Devis_42.pdf", "commercial_quote"], ["Proposition-commerciale.xls", "commercial_quote"],
  ["Devis_quantitatif_estimatif.pdf", "bpu_dqe"], ["DPGF_devis.pdf", "dpgf"],
  ["CCTP_annexe_à_la_proposition_commerciale.pdf", "cctp"],
])("keeps filename hints tentative and distinct for %s", (fileName, kind) => {
  const result = getHeuristicAffaireDocumentClassification({ fileName });
  expect(result.documentKind).toBe(kind);
  if (kind === "commercial_quote") expect(deriveAffaireIntakeClassificationStatus(result)).toBe("ambiguous");
});

it("reports partial reading only for actual drawing notes in a local inspection", async () => {
  for (const [line, status] of [["V-01 EFS DN50", "partial"], ["Plan RDC", "unread"]]) {
    const input = await sample("Plan RDC", line);
    const { result } = await classifyAffaireIntakeDocument({
      ...input, fileName: "Plan_RDC.pdf", ai: { ...input.ai, source: "rules_only" },
    });
    expect(result.extractedMetadata.contentReading?.status).toBe(status);
  }
});
