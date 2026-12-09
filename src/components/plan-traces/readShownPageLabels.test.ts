import type { PDFPageProxy } from "pdfjs-dist";
import { describe, expect, it } from "vitest";

import { shownPageLabelsReader } from "@/components/plan-traces/readShownPageLabels";
import { agreedClue, annotationClue, clueFromLabel, rankPostesForClue, type PlanClue, type PreselectionPoste } from "@/lib/takeoff/poste-preselection";
import { annotationsOf, labelAt, labelsAlong } from "@/lib/takeoff/poste-preselection-labels";

// A fictional plumbing sheet: each line of text at its top-left corner in page points (y down), 8 pt high.
const HEIGHT = 842;
type Line = { str: string; x: number; y: number };
function pageOf(lines: readonly Line[]) {
  return {
    userUnit: 1,
    getViewport: () => ({ transform: [1, 0, 0, -1, 0, HEIGHT], convertToViewportPoint: (x: number, y: number) => [x, HEIGHT - y] }),
    getTextContent: async () => ({ items: lines.map(({ str, x, y }) => ({ str, width: str.length * 5, transform: [8, 0, 0, 8, x, HEIGHT - y] })) }),
  } as unknown as PDFPageProxy;
}
async function labelsOf(lines: readonly Line[]) {
  const read = await shownPageLabelsReader(pageOf(lines), undefined)();
  if (read.status !== "read") throw new Error(read.reason);
  return read.labels;
}

const postes: PreselectionPoste[] = [
  { itemId: "ecs", label: "Tube cuivre ECS 20/22", sectionPath: ["LOT 12 PLOMBERIE"], expectedUnit: "ml" },
  { itemId: "ef", label: "Tube cuivre EF 20/22", sectionPath: ["LOT 12 PLOMBERIE"], expectedUnit: "ml" },
  { itemId: "ef-pvc", label: "Tube PVC pression EF Ø25", sectionPath: ["LOT 12 PLOMBERIE"], expectedUnit: "ml" },
];

describe("shownPageLabelsReader", () => {
  it("reads an ID/OD pair whose network follows it, as « Postes compatibles » reads it, beside the labels the pipe reader keeps", async () => {
    const labels = await labelsOf([
      { str: "Cuivre 20/22 EF", x: 100, y: 100 },
      { str: "EF - Cuivre 20/22", x: 400, y: 100 },
      { str: "Voir détail 3", x: 100, y: 400 },
    ]);
    expect(labels.map(({ text }) => text).toSorted()).toEqual(["Cuivre 20/22 EF", "EF - Cuivre 20/22"]);
    const tapped = labelAt(labels, { x: 110, y: 96 });
    expect(tapped?.text).toBe("Cuivre 20/22 EF");
    const ranked = rankPostesForClue(agreedClue([clueFromLabel(tapped!.text, { measure: "length", places: [] })]), postes);
    expect(ranked).toEqual([{ itemId: "ef", score: 11, reasons: "EF 20/22 · Cuivre · ml" }]);
  });

  it("reads « 20/22 » printed over its network, and a run beside both proposes the postes of that network and size", async () => {
    // « EF » on its own line starts another label: two labels, the size and the network.
    const labels = await labelsOf([{ str: "20/22", x: 100, y: 100 }, { str: "EF", x: 100, y: 110 }]);
    expect(labels.map(({ text }) => text)).toEqual(["20/22", "EF"]);
    const run = [{ x: 50, y: 116 }, { x: 300, y: 116 }];
    const along = annotationsOf(labelsAlong(labels, [run]))
      .map((annotation) => annotationClue(annotation.map(({ text }) => clueFromLabel(text, { measure: "length", places: [] })) as [PlanClue, ...PlanClue[]]));
    expect(rankPostesForClue(agreedClue(along), postes)).toEqual([{ itemId: "ef", score: 9, reasons: "EF 20/22 · ml" }]);
  });

  it("keeps no sheet title, sheet number or dimension printing other words beside a size or a network", async () => {
    const labels = await labelsOf([
      { str: "Feuille 20/22", x: 100, y: 100 }, { str: "Cartouche – Plan du réseau EF", x: 100, y: 300 }, { str: "Cote 20/22", x: 400, y: 100 },
    ]);
    expect(labels).toEqual([]);
  });

  it("reads « 20/22 » alone: the postes of that size, whatever their network", async () => {
    const labels = await labelsOf([{ str: "20/22", x: 100, y: 100 }]);
    const tapped = labelAt(labels, { x: 105, y: 97 });
    expect(tapped?.text).toBe("20/22");
    expect(rankPostesForClue(agreedClue([clueFromLabel(tapped!.text, { measure: "length", places: [] })]), postes).map(({ itemId }) => itemId))
      .toEqual(["ecs", "ef"]);
  });
});
