import { describe, expect, it } from "vitest";
import { displayReference, freezeReference, readReference, splitBasis, withBasis } from "../estimates/offer-basis";
import { patchEstimateVersionSchema } from "../estimates/schemas";
import { createEmptyAffaireIntakeExtractedMetadata } from "./intake";
import { complements, referenceChoices } from "./dce-offer-references";

const plan = {
  index: 0,
  file: { path: "Interne/Plan  A_Rev02.pdf", size: 12, parts: ["a".repeat(64)] },
  heading: { source: "Cartouche", revision: "02", issueDate: "2026-01-30", datedIndex: true },
} as const;
const source = { ...plan, file: { ...plan.file, parts: [...plan.file.parts] } };

describe("références d’une offre", () => {
  it("propose sans cocher et garde la principale parmi les copies de même nom", async () => {
    const copy = { ...source, index: 1 };
    const choices = await referenceChoices([copy, source], [source], []);
    expect(choices).toHaveLength(1);
    expect(choices[0]).toMatchObject({
      name: "Plan  A_Rev02.pdf",
      principal: true,
      index: 0,
      checked: false,
      date: "2026-01-30",
      revision: "02",
    });
    expect(freezeReference(choices[0])).not.toContain("Interne");
  });

  it("intègre les pièces individuelles sans doubler une copie du DCE ni publier son chemin", async () => {
    const doc = {
      documentId: "demo", uploadStatus: "uploaded" as const, fileName: "Privé/Note_RevB.pdf",
      documentPriority: "primary" as const, detectedCategory: "annexes" as const, confidence: 1,
      extractedMetadata: createEmptyAffaireIntakeExtractedMetadata(), issues: [],
    };
    doc.extractedMetadata.planRevisionProof = {
      source: "title_block", indexSource: "filename",
      identity: { number: "110", level: null, discipline: null, building: null, revision: "B" },
    };
    const position = { id: "depot", index: 0 };
    const extra = complements([doc, { ...doc, isBeingDeleted: true },
      { ...doc, extractedMetadata: { ...doc.extractedMetadata, dce: position } }], [position]);
    expect(extra).toHaveLength(1);
    const [choice] = await referenceChoices([], [], [], extra);
    expect(choice).toMatchObject({ name: "Note_RevB.pdf", revision: "B", date: "", principal: true });
    expect(choice.hint).toContain("lu dans le nom");
    const text = freezeReference({ ...choice, date: "2026-04-03" });
    expect(text).not.toMatch(/Privé|demo/);
    expect((await referenceChoices([], [], [text], extra))[0]).toMatchObject({ checked: true, documentId: "demo" });
    expect(() => freezeReference({ ...choice, date: "2026-04-03", name: "Plan_Δ.pdf" })).toThrow();
  });

  it("laisse les contradictions à corriger et refuse les données incomplètes ou impossibles", async () => {
    const [choice] = await referenceChoices([{ ...source, heading: { ...plan.heading, revision: "03" } }], [], []);
    expect(choice).toMatchObject({ date: "", revision: "" });
    for (const [revision, date] of [
      ["", "2026-01-01"],
      ["A", "2026-02-29"],
      ["B\nC", "2026-01-01"],
    ])
      expect(() => freezeReference({ ...choice, revision, date })).toThrow();
  });

  it("isole les versions après renommage, remplacement ou retrait et conserve les corrections", async () => {
    const [choice] = await referenceChoices([source], [], []);
    const v1 = freezeReference({ ...choice, date: "2024-02-29", revision: "X" });
    const [restored] = await referenceChoices([source], [], [v1]);
    expect(restored).toMatchObject({ index: 0, checked: true, date: "2024-02-29", revision: "X" });
    for (const rows of [
      [],
      [{ ...source, file: { ...source.file, path: "Autre.pdf" } }],
      [{ ...source, file: { ...source.file, parts: ["b".repeat(64)] } }],
    ]) {
      const next = await referenceChoices(rows, rows, [v1]);
      expect(next.filter((r) => r.checked).map(freezeReference)).toEqual([v1]);
      expect(next[0].index).toBeUndefined();
      expect(freezeReference({ ...next[0], revision: "Y" })).not.toEqual(v1);
      expect(displayReference(v1)).toBe("Plan  A_Rev02.pdf · Indice X · Date 29/02/2024");
    }
    const legacy = "Annexe.pdf · réf. 112233445566";
    expect(displayReference(legacy)).toBe(legacy);
    expect((await referenceChoices([], [], [legacy]))[0]).toMatchObject({
      name: "Annexe.pdf",
      revision: "",
      date: "",
    });
  });

  it("réserve les 5 000 caractères aux précisions même avec une liste longue", async () => {
    const [choice] = await referenceChoices([source], [], []);
    const lines = Array.from({ length: 120 }, (_, i) => freezeReference({ ...choice, name: i + "_Plan.pdf" }));
    const limits = "a".repeat(5000);
    const exclusions = withBasis(lines, limits);
    const accepts = (text: string) =>
      patchEstimateVersionSchema.safeParse({ exclusions: text, expected_content_revision: 1 }).success;
    expect(accepts(exclusions)).toBe(true);
    expect(accepts(exclusions + "a")).toBe(false);
    expect(accepts(exclusions.replace("(120)", "(121)"))).toBe(false);
    expect(splitBasis(exclusions)).toEqual({ references: lines, limits });
    expect(readReference(lines[0])?.name).toBe("0_Plan.pdf");
    expect(withBasis([], limits)).toEqual(limits);
  });
});
