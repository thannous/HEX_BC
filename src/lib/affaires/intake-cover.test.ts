import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createEmptyAffaireIntakeExtractedMetadata, intakeCoverCategory, intakeDocumentSourceMetadata, normalizeAffaireIntakeExtractedMetadata,
} from "./intake";
import { classifyAffaireIntakeDocument } from "./intake-classification";
import { readIntakeCover } from "./intake-cover";
import { readIntakePdfDeposit } from "./intake-plan-revisions-server";
import { buildAffaireIntakeReanalysisUpdate } from "./intake-reanalysis";

const page = (header: string, rest = "") => ({
  text: header + "\n" + rest, alternateRegionText: header, textTruncated: false, failed: false,
});
const hint = (title: string, rest?: string) => readIntakeCover(page(title, rest), 1, false);
const schedule = "NOMENCLATURE DES PORTES\nRepère Désignation Quantité";
const layout = "Plan d'implantation - plomberie";

describe("local PDF proposals before dossier analysis", () => {
  it.each([
    ["Cahier des clauses techniques particulières", "cctp"],
    ["C.C.T.P. - Plomberie", "cctp"],
    ["CCTP lot 02", "cctp"],
    ["Bordereau des prix unitaires", "bpu_dqe"],
    ["DQE", "bpu_dqe"],
    ["BPU / DQE", "bpu_dqe"],
    ["CCTP: plomberie", "cctp"],
    ["Détail quantitatif estimatif", "bpu_dqe"],
    ["Décomposition du prix global et forfaitaire", "dpgf"],
    ["DPGF", "dpgf"],
    [schedule, "nomenclature"],
    ["Proposition commerciale\nRéférence devis 321", "commercial_quote"],
  ])("recognises a heading on page one of %s", (title, kind) => {
    expect(hint(title)).toBe(kind);
  });

  it.each([
    "", "Voir CCTP", "DPGF à compléter", "Demande de prix\nBPU", "Sommaire\nCCTP",
    "Voir : CCTP", "Annexe-DPGF", "CCTP-DPGF", "CCTP : DPGF", "C.C.T.P.:D.P.G.F.",
    "CCTP / DPGF", "CCTP–BPU", "DPGF—CCTP", "CCTP | DPGF", "CCTP et DPGF", "BPU + DPGF",
    "CCTP : Décomposition du prix global et forfaitaire",
    "CCTP\nDPGF", "CCTP - DPGF", "DPGF\nBordereau des prix unitaires", "Liste des pièces\nCCTP",
    "Nomenclature des portes", schedule + "\nPrix unitaires", layout, "Plan de prévention\nÉchelle 1/100",
    "Plan de niveau\nÉchelle 1/100\nNomenclature des portes\nRepère Quantité",
  ])("leaves an ambiguous title or scan unassigned (%s)", title => {
    expect(hint(title)).toBeUndefined();
  });

  it("uses a drawing title and scale or cartouche together, never a body reference or a partial read", () => {
    const drawing = page(layout, "Échelle 1/100");
    expect(readIntakeCover(drawing, 1, false)).toBe("plans");
    expect(readIntakeCover({ ...page(""), regionText: layout, text: layout }, 1, true)).toBe("plans");
    expect(readIntakeCover(drawing, 2, true)).toBeUndefined();
    expect(hint("", "CCTP\nPlan de niveau\nÉchelle 1/100")).toBeUndefined();
    expect(readIntakeCover({ ...drawing, textTruncated: true }, 1, true)).toBeUndefined();
    expect(readIntakeCover({ ...drawing, failed: true }, 1, true)).toBeUndefined();
    expect(readIntakeCover(page(schedule), 1, true)).toBeUndefined();
    expect(intakeCoverCategory("nomenclature")).toBe("annexes");
  });

  it("stores no raw cover text and never accepts a sale through metadata", () => {
    const facts = { ...createEmptyAffaireIntakeExtractedMetadata(), coverHint: "dpgf" as const };
    expect(normalizeAffaireIntakeExtractedMetadata(facts)).toEqual(facts);
    expect(normalizeAffaireIntakeExtractedMetadata({ ...facts, coverHint: "accepted_quote" }).coverHint).toBeUndefined();
    expect(intakeDocumentSourceMetadata(facts)).toEqual({ coverHint: "dpgf" });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("keeps a renamed schedule out of the drawings even under rules alone, and retains a manual override", { timeout: 30_000 }, async () => {
    vi.stubEnv("MERGEONE_INTAKE_DECISIONS", "0");
    const pdf = await PDFDocument.create();
    pdf.addPage([600, 450]).drawText(schedule, { x: 25, y: 408, size: 12, lineHeight: 16 });
    const blob = new File([new Uint8Array(await pdf.save())], "plan-rdc.pdf", { type: "application/pdf" });
    const deposit = await readIntakePdfDeposit(blob, 10_000);
    expect(deposit).toEqual({ coverHint: "nomenclature", planRevisionProof: null });
    const existingMetadata = { ...createEmptyAffaireIntakeExtractedMetadata(), ...deposit };
    const ai = { source: "rules_only" as const, run: vi.fn() };
    const classification = await classifyAffaireIntakeDocument({
      bytes: await blob.arrayBuffer(), fileName: blob.name, mimeType: blob.type, existingMetadata, ai,
    });
    expect(ai.run).not.toHaveBeenCalled();
    expect(classification.result.documentKind).toBe("annexes");
    expect(classification.result.extractedMetadata.drawingView).toBeUndefined();
    const update = buildAffaireIntakeReanalysisUpdate({
      document: { document_kind: "cctp", extracted_metadata: existingMetadata },
      classification, preserveManualClassification: true, now: "2026-01-02T00:00:00Z",
    });
    expect(update.values.document_kind).toBeUndefined();
    expect(update.values.classification_status).toBe("classified");
  });
});
