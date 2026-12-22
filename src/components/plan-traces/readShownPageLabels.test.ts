import type { PDFPageProxy } from "pdfjs-dist";
import { describe, expect, it } from "vitest";

import { shownPageLabelsReader } from "@/components/plan-traces/readShownPageLabels";
import { agreedClue, clueFromLabel, rankPostesForClue, type PreselectionPoste } from "@/lib/takeoff/poste-preselection";
import { labelAt, labelsAlong } from "@/lib/takeoff/poste-preselection-labels";
import { readLabelBlocks } from "@/lib/takeoff/vectors/labels";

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
  it("takes no mark, level or progress for a pipe's label, and keeps the usual annotations", async () => {
    const at = (texts: readonly string[]) => labelsOf(texts.map((str, i) => ({ str, x: 100, y: 60 + 40 * i }))).then((labels) => labels.map(({ text }) => text));
    expect(await at(["Repère DN100", "Niveau Ø110", "Rep. Ø110", "EF 90 %"])).toEqual([]);
    const pipes = ["EU PVC DN100", "Ø110", "EU PVC DN100 pente 1 %", "Ø110 calorifugé", "Cuivre 20/22 mm", "EU Ø110 2 %", "Collecteur DN100"];
    expect((await at(pipes)).toSorted()).toEqual(pipes.toSorted());
  });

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
    expect(ranked).toEqual([{ itemId: "ef", score: 11, reasons: "EF 20/22 · Cuivre · ml", agreeing: 3 }]);
  });

  it("never gives « 20/22 » the network of a label printed near it: over it, or on a pipe running beside", async () => {
    const rank = (texts: readonly string[]) => rankPostesForClue(agreedClue(texts.map((text) => clueFromLabel(text, { measure: "length", places: [] }))),
      postes).map(({ itemId }) => itemId);
    for (const network of [{ str: "EF", x: 100, y: 110 }, { str: "EF", x: 110, y: 115 }]) {
      // « EF » on its own line starts another label: two labels, the size and the network.
      const labels = await labelsOf([{ str: "20/22", x: 100, y: 100 }, network]);
      expect(labels.map(({ text }) => text)).toEqual(["20/22", "EF"]);
      // A tap on the size: the postes of that size, whatever their network.
      expect(rank([labelAt(labels, { x: 105, y: 97 })!.text])).toEqual(["ecs", "ef"]);
      // A run beside both: they do not agree on anything, nothing ranks.
      expect(rank(labelsAlong(labels, [[{ x: 50, y: 118 }, { x: 300, y: 118 }]]).map(({ text }) => text))).toEqual([]);
    }
  });

  it("reads a line naming its network after its size as another pipe's label: never the network of the line over it", async () => {
    const labels = await labelsOf([{ str: "EF", x: 100, y: 100 }, { str: "Cuivre 20/22 ECS", x: 100, y: 110 }]);
    expect(labels.map(({ text }) => text)).toEqual(["EF", "Cuivre 20/22 ECS"]);
    const rank = (texts: readonly string[]) => rankPostesForClue(agreedClue(texts.map((text) => clueFromLabel(text, { measure: "length", places: [] }))),
      postes);
    expect(rank([labelAt(labels, { x: 110, y: 107 })!.text])).toEqual([{ itemId: "ecs", score: 11, reasons: "ECS 20/22 · Cuivre · ml", agreeing: 3 }]);
    expect(rank([labelAt(labels, { x: 103, y: 97 })!.text]).map(({ itemId }) => itemId)).toEqual(["ef", "ef-pvc"]);
    expect(rank(labelsAlong(labels, [[{ x: 50, y: 113 }, { x: 300, y: 113 }]]).map(({ text }) => text))).toEqual([]);
  });

  it("keeps no percentage of a title block as a slope: « 90 % EF », « 20/22 90 % »", async () => {
    expect(await labelsOf([{ str: "90 % EF", x: 100, y: 100 }, { str: "20/22 90 %", x: 100, y: 300 }])).toEqual([]);
    const labels = await labelsOf([{ str: "Ø110 mm EU 2 %", x: 100, y: 100 }]);
    expect(labels.map(({ text }) => text)).toEqual(["Ø110 mm EU 2 %"]);
  });

  it("reads the texts of other trades as the vector reading does: ducts, cables, slopes and title blocks", async () => {
    const lines = [
      { str: "Gaine 400x200", x: 100, y: 100 }, { str: "400x200", x: 300, y: 100 }, { str: "Soufflage Ø250", x: 500, y: 100 },
      { str: "Câble U1000 R2V 3G2,5", x: 100, y: 200 }, { str: "3x2,5 mm²", x: 300, y: 200 }, { str: "Chemin de câbles 300x60", x: 500, y: 200 },
      { str: "CFO", x: 100, y: 300 }, { str: "Pente 2 %", x: 300, y: 300 }, { str: "Taux de remplissage 90 %", x: 500, y: 300 },
    ];
    const labels = await labelsOf(lines);
    const vector = readLabelBlocks(lines.map(({ str, x, y }) => ({ str, x, y, width: str.length * 5, height: 8, angle: 0 })));
    expect(labels.map(({ text }) => text)).toEqual(vector.map(({ text }) => text));
    expect(labels.map(({ text }) => text)).toEqual(["Soufflage Ø250"]);
    // A duct run beside its dimensions reads no label: nothing is proposed, as on the vector reading.
    expect(labelsAlong(labels, [[{ x: 90, y: 104 }, { x: 450, y: 104 }]])).toEqual([]);
  });

  it("reads a size in millimetres or with its slope as a pipe annotation", async () => {
    const labels = await labelsOf([
      { str: "Cuivre 20/22 mm", x: 100, y: 100 }, { str: "EF 20/22 pente 1 %", x: 100, y: 300 }, { str: "Feuille 20/22", x: 400, y: 100 },
    ]);
    expect(labels.map(({ text }) => text).toSorted()).toEqual(["Cuivre 20/22 mm", "EF 20/22 pente 1 %"]);
    const clueAt = (point: { x: number; y: number }) => agreedClue([clueFromLabel(labelAt(labels, point)!.text, { measure: "length", places: [] })]);
    expect(rankPostesForClue(clueAt({ x: 110, y: 96 }), postes).map(({ itemId }) => itemId)).toEqual(["ecs", "ef"]);
    expect(rankPostesForClue(clueAt({ x: 110, y: 296 }), postes).map(({ itemId }) => itemId)).toEqual(["ef"]);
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
