import { describe, expect, it, vi } from "vitest";
import { identify, type Decision } from "./dce-triage";
import * as client from "./dce-client";
import { originalPositions, splitSelection, workingFolder } from "./dce-workspace";
import { validatedBase, verifyBase } from "./dce-basis";
import { splitBasis, withBasis } from "../estimates/offer-basis";
import { hasOfferLimitsText } from "../estimates/offer-choice";
import { isRecalledInLimits } from "../estimates/offer-limits-recall";

function deposit(id: string, path: string, decision: Decision, confirmed: boolean, content = id): client.Dossier {
  return {
    id: id.repeat(64),
    files: [{ path, size: 20, parts: [content.repeat(64)] }],
    signals: [identify(path)],
    draft: { lots: ["Lot 21 · Plomberie"], decisions: [decision], confirmed: confirmed ? [0] : [], revision: 4 },
  };
}

describe("dossier de travail", () => {
  it("préserve le choix manuel entre imports, restitue les positions et ne cite qu'une copie", () => {
    const sources = [
      deposit("a", "Lot 21/Copie.pdf", "keep", false),
      deposit("b", "Confidentiel/Plan 71002 P03 2027-01-01.pdf", "keep", true, "a"),
      deposit("c", "Interne/Annexe.pdf", "reference", true),
    ];
    const before = structuredClone(sources);
    const work = workingFolder(sources)!;
    expect(work.draft).toMatchObject({ decisions: ["skip", "keep", "reference"], confirmed: [1, 2] });
    expect(originalPositions(work)[1]).toMatchObject({ id: sources[1].id, index: 0 });
    const pieces = splitSelection(work, work.draft!, work.draft!.confirmed);
    expect(pieces[1].local).toEqual({ lots: sources[1].draft!.lots, decisions: ["keep"], confirmed: [0] });
    expect(pieces[2].local).toEqual({ lots: sources[2].draft!.lots, decisions: ["reference"], confirmed: [0] });
    expect(validatedBase(work.files, work.draft!).map((p) => p.name)).toEqual(["Plan 71002 P03 2027-01-01.pdf"]);
    expect(sources).toEqual(before);
    sources[0].draft!.confirmed = [0];
    const conflict = workingFolder(sources)!;
    expect(conflict.draft!.decisions).toEqual(["keep", "keep", "reference"]);
    expect(validatedBase(conflict.files, conflict.draft!)).toHaveLength(1);
  });

  it("conserve deux indices homonymes et ignore les propositions et les autres statuts", () => {
    const sources = [
      deposit("a", "A/Plan.pdf", "keep", true),
      deposit("b", "B/Plan.pdf", "keep", true),
      deposit("c", "C/Annexe.pdf", "keep", false),
      deposit("d", "D/Note.txt", "review", true),
      deposit("e", "E/Archive.txt", "skip", true),
    ];
    const work = workingFolder(sources)!;
    const base = validatedBase(work.files, work.draft!);
    expect(base.map((b) => b.name)).toEqual(["Plan.pdf", "Plan.pdf"]);
    expect(base[0].key).not.toBe(base[1].key);
  });

  it("refuse un dossier incomplet ou dont le classement vient de changer", async () => {
    const d = deposit("b", "A/Plan.pdf", "keep", true);
    const preview = vi.spyOn(client, "previewDce");
    try {
      preview
        .mockResolvedValueOnce({ ids: [d.id, "c"] })
        .mockResolvedValueOnce({ ids: [d.id] })
        .mockResolvedValueOnce({ draft: { ...d.draft, confirmed: [] } });
      for (let i = 0; i < 2; i++) {
        await expect(verifyBase("demo", originalPositions(d), d.draft!)).rejects.toThrow("Le dossier a changé");
      }
    } finally {
      preview.mockRestore();
    }
  });

  it("isole les réserves des noms des pièces même après remplacement et retrait", () => {
    const names = ["Pose de la conduite.pdf · réf. aabbccddeeff", "A02.xlsx · réf. 112233445566"];
    const text = withBasis(names, "Néant");
    expect(hasOfferLimitsText(text)).toBe(false);
    expect(isRecalledInLimits(text, "Pose de la conduite")).toBe(false);
    expect(splitBasis(text)).toEqual({ references: names, limits: "Néant" });
    const clauses = "Hors prestation\n• Pose de la conduite";
    expect(withBasis([], splitBasis(withBasis(names, clauses)).limits)).toBe(clauses);
    const incomplete = "Documents de référence du chiffrage (1)\n• Un seul texte";
    expect(splitBasis(incomplete)).toEqual({ references: [], limits: incomplete });
  });
});
