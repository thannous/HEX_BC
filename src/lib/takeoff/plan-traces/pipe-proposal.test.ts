import { describe, expect, it } from "vitest";
import { readLabelBlocks } from "../vectors/labels";
import { findPipeProposals } from "./pipe-proposal";
import { pipePosteMatches, type PickedPipe } from "./trace-pick";
import type { DrawnStrokes } from "./drawn-strokes";

type Line = [number, number, number, number];
function drawing(pipes: Line[], leaders: Line[]): DrawnStrokes {
  const segments = [...pipes, ...leaders];
  return {
    pageSize: { width: 1000, height: 500 },
    count: segments.length,
    segments: Float32Array.from(segments.flat()),
    styleOf: Uint32Array.from(segments, (_, i) => Number(i >= pipes.length)),
    subpathOf: Uint32Array.from(segments, (_, i) => i),
    styles: ["#4480ff", "#000000"].map((color) => ({ color, width: 0.6, dashed: false, layer: null })),
  };
}
const label = (str: string, x: number, y = 110) => ({ str, x, y, width: 56, height: 6, angle: 0 });
const search = { dn: 20 };
const main: Line = [50, 150, 450, 150];
const drop: Line = [450, 150, 450, 250];

describe("Tracé proposé depuis les renvois imprimés", () => {
  it("retrouve le coude et ses deux preuves sans substituer le DN demandé au diamètre imprimé", () => {
    const plan = drawing(
      [main, drop],
      [
        [110, 110, 110, 150],
        [310, 110, 310, 150],
      ],
    );
    const routes = findPipeProposals(
      plan,
      readLabelBlocks([label("EF - Cuivre DN25", 100), label("EF - Cuivre DN25", 300)]),
      search,
    );
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({ dn: 25, network: "EF" });
    expect(routes[0].proof).toHaveLength(2);
    expect(routes[0].points).toEqual([
      { x: 0.05, y: 0.3 },
      { x: 0.45, y: 0.3 },
      { x: 0.45, y: 0.5 },
    ]);
    expect(findPipeProposals(plan, [], search)).toEqual([]);
  });
  it.each([
    ["EF DN20", "EF cuivre DN20", "EF PVC DN20"],
    ["EF-Nord DN20", "EF-Sud DN20", "EF DN20"],
    ["EF-Nord DN20", "EF-Sud", "EF DN20"],
    ["EF DN20", "ECS DN20", "EF DN20"],
    ["EF DN20", "EF Ø20", "EF DN20"],
  ])("refuse les repères contradictoires %s / %s / %s", (...texts) => {
    const xs = [100, 220, 340];
    const plan = drawing(
      [main],
      xs.map((x) => [x + 5, 110, x + 5, 150]),
    );
    expect(findPipeProposals(plan, readLabelBlocks(texts.map((t, i) => label(t, xs[i]))), search)).toEqual([]);
  });
  it("refuse un renvoi qui bifurque quel que soit l’ordre des branches", () => {
    const legs: Line[] = [
      [100, 120, 75, 150],
      [100, 120, 125, 170],
    ];
    for (const branches of [legs, [...legs].reverse()]) {
      const plan = drawing(
        [
          [25, 150, 90, 150],
          [120, 170, 300, 170],
        ],
        [[100, 100, 100, 120], ...branches],
      );
      expect(findPipeProposals(plan, readLabelBlocks([label("EF DN20", 100, 100)]), search)).toEqual([]);
    }
  });
  it("conserve un diamètre contradictoire porté par plusieurs renvois sur la même conduite", () => {
    const labels = readLabelBlocks([label("EF - Cuivre DN20", 100), label("EF - Cuivre DN25", 300)]);
    const x: Line = [110, 110, 110, 150],
      a: Line = [310, 110, 310, 150],
      b: Line = [340, 110, 340, 150];
    for (const leaders of [
      [x, a],
      [x, a, b],
      [b, a, x],
    ]) {
      expect(findPipeProposals(drawing([main], leaders), labels, search)).toEqual([]);
    }
  });

  it("exige un repère à cible unique pour proposer la conduite et présenter une preuve", () => {
    const shared = label("EF-Nord - Cuivre DN20", 300);
    const leaders: Line[] = [
      [310, 110, 310, 150],
      [340, 110, 340, 150],
    ];
    expect(findPipeProposals(drawing([main], leaders), readLabelBlocks([shared]), search)).toEqual([]);
    const single = label("EF DN20", 100);
    const [route] = findPipeProposals(
      drawing([main], [...leaders, [110, 110, 110, 150]]),
      readLabelBlocks([shared, single]),
      search,
    );
    expect(route.proof.map((proof) => proof.text)).toEqual([single.str]);
    expect(new Set(route.constraintLabels)).toEqual(new Set([single.str, shared.str]));
    const pick: PickedPipe = { ...route, labels: [single.str], action: "apply" };
    const matches = (label: string) => pipePosteMatches({ itemId: "p", label, expectedUnit: "m", sectionPath: [] }, pick);
    expect(matches("EF-Nord - Cuivre DN20")).toBe(true);
    expect(matches("EF-Sud - Cuivre DN20")).toBe(false);
    expect(matches("EF-Nord - PVC DN20")).toBe(false);
  });

  it("écarte un fragment de hachure collé au texte au bord de la conduite", () => {
    const plan = drawing(
      [main],
      [
        [110, 110, 110, 150],
        [330, 147.56, 330, 147.66],
      ],
    );
    const labels = readLabelBlocks([label("EF - Cuivre DN20", 100), label("EU PVC DN100", 300, 140.4)]);
    expect(findPipeProposals(plan, labels, search).map((pipe) => pipe.dn)).toEqual([20]);
  });

  it("arrête la mesure à un changement de section sans reporter le premier DN après le réducteur", () => {
    const pipes: Line[] = [
      [50, 149, 250, 149],
      [50, 151, 250, 151],
      [250, 148, 450, 148],
      [250, 152, 450, 152],
    ];
    const [route] = findPipeProposals(
      drawing(pipes, [[110, 110, 110, 150]]),
      readLabelBlocks([label("EF Cuivre DN20", 100)]),
      search,
    );
    expect(route.points).toEqual([
      { x: 0.05, y: 0.3 },
      { x: 0.25, y: 0.3 },
    ]);
  });

  it("arrête le DN au coude quand les deux parois de la branche portent une autre largeur", () => {
    const pipes: Line[] = [
      [50, 149.5, 251, 149.5],
      [50, 150.5, 251, 150.5],
      [249, 149.5, 249, 300],
      [251, 149.5, 251, 300],
    ];
    const [route] = findPipeProposals(
      drawing(pipes, [[110, 110, 110, 150]]),
      readLabelBlocks([label("EF Cuivre DN20", 100)]),
      search,
    );
    expect(route.points).toEqual([
      { x: 0.05, y: 0.3 },
      { x: 0.25, y: 0.3 },
    ]);
  });

  it("suit le tube calorifugé quand ses deux parois continues traversent les tirets de la jaquette", () => {
    const pipes: Line[] = [
      [50, 149, 250, 149],
      [250, 149, 450, 149],
      [50, 151, 250, 151],
      [250, 151, 450, 151],
    ];
    for (let x = 50; x < 450; x += 40) pipes.push([x, 147, x + 20, 147], [x, 153, x + 20, 153]);
    const [route] = findPipeProposals(
      drawing(pipes, [[110, 110, 110, 150]]),
      readLabelBlocks([label("EF DN20 +calo", 100)]),
      search,
    );
    expect(route.points).toEqual([
      { x: 0.05, y: 0.3 },
      { x: 0.45, y: 0.3 },
    ]);
  });

  it("refuse un libellé superposé ou un renvoi qui nomme deux diamètres", () => {
    const ink = drawing([main], [[110, 110, 110, 150]]);
    const [printed] = readLabelBlocks([label("EF Cuivre DN20", 100)]);
    expect(findPipeProposals(ink, [{ ...printed, superposed: true }], search)).toEqual([]);
    for (const text of ["EF cuivre DN20 et DN25", "EF cuivre DN21 et DN22", "EF DN20.5 et DN25.5"]) {
      expect(findPipeProposals(ink, readLabelBlocks([label(text, 100)]), search)).toEqual([]);
    }
  });

  it("vérifie le DN, le matériau, le réseau et les sections du poste récepteur", () => {
    const pipe: PickedPipe = { dn: 20, network: "EF", labels: ["EF - Cuivre DN20"], constraintLabels: ["EF - Cuivre DN20", "EF-Nord DN20"], action: "apply" };
    const matches = (label: string, sectionPath: string[] = []) =>
      pipePosteMatches({ itemId: "p", label, expectedUnit: "m", sectionPath }, pipe);
    expect(matches("Canalisation cuivre ECS DN20")).toBe(false);
    expect(matches("Canalisation cuivre DN20", ["Eau chaude sanitaire"])).toBe(false);
    expect(matches("EM - Cuivre DN20")).toBe(false);
    expect(matches("EF - Cuivre DN20", ["EF-Nord", "EF-Sud"])).toBe(false);
    expect(matches("EF - Cuivre DN20", ["EF-Sud", "EF-Nord"])).toBe(true);
    expect(matches("EF-Sud - Cuivre DN20")).toBe(false);
    expect(matches("EF - PVC DN20")).toBe(false);
    expect(matches("EF - Cuivre DN25")).toBe(false);
    expect(matches("EF-Nord - Cuivre DN20")).toBe(true);
  });
});
