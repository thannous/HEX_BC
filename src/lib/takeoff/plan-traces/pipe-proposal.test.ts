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
  it("vérifie le DN, le matériau, le réseau et les sections du poste récepteur", () => {
    const pipe: PickedPipe = { dn: 20, network: "EF", labels: ["EF - Cuivre DN20", "EF-Nord DN20"], action: "apply" };
    const matches = (label: string, sectionPath: string[] = []) =>
      pipePosteMatches({ itemId: "p", label, expectedUnit: "m", sectionPath }, pipe);
    expect(matches("Canalisation cuivre ECS DN20")).toBe(false);
    expect(matches("Canalisation cuivre DN20", ["Eau chaude sanitaire"])).toBe(false);
    expect(matches("EM - Cuivre DN20")).toBe(false);
    expect(matches("EF-Sud - Cuivre DN20")).toBe(false);
    expect(matches("EF - PVC DN20")).toBe(false);
    expect(matches("EF - Cuivre DN25")).toBe(false);
    expect(matches("EF-Nord - Cuivre DN20")).toBe(true);
  });
});
