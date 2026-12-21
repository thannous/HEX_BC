import { expect, it } from "vitest";
import { drawnExclusion } from "./drawn-exclusion";
import { createDrawnSelectionIndex } from "./drawn-selection";
import { strokesOf, pieces, type Pt } from "./drawn-selection.test-utils";

const title = (str: string, x: number, y: number) => ({ str, x, y, angle: 0, height: 8, width: 30 });
const rect: Pt[] = [[500, 300], [720, 300], [720, 450], [500, 450], [500, 300]];
const strokes = strokesOf({ lines: [rect, [[149, 110], [377, 110]], [[147, 107], [153, 113]], [[373, 107], [379, 113]]] });
const line = (x: number, y: number, x1: number) => ({ style: strokes.styles[0], points: [{ x, y }, { x: x1, y }] });

it.each(["Détail A", "Cartouche", "Légende", "Synoptique"])("isolates the frame titled %s, not an isolated branch", name => {
  const reason = drawnExclusion(strokes, [title(name, 510, 325)]);
  expect(reason(line(520, 400, 690))).toBeTruthy();
  expect(reason(line(490, 400, 690))).toBeNull();
  expect(reason(line(780, 400, 818))).toBeNull();
});

it("keeps the third row of the legend separate from a real branch", () => {
  const reason = drawnExclusion(strokes, [title("LÉGENDE",38,33), title("EF",40,60), title("ECS",40,77), title("EU",40,94)]);
  expect(reason(line(82,91,120))).toBe("Légende");
  expect(reason(line(440,91,478))).toBeNull();
});

it("reads the continuation of a legend on a sheet turned through 90 degrees", () => {
  const reason = drawnExclusion(strokes, [title("LÉGENDE",500,38), title("ECS",456,40), title("EF",473,40)]
    .map(t => ({ ...t, angle: Math.PI / 2 })));
  const vertical = (x: number) => ({ style: strokes.styles[0], points: [{ x, y: 62 }, { x, y: 100 }] });
  expect(reason(vertical(459))).toBe("Légende");
  expect(reason(vertical(388))).toBeNull();
});

it.each([false, true])("excludes rejoined half ticks when selecting the same pen (split=%s)", split => {
  const ticks: Pt[][] = [[[147, 107], [150, 110], [153, 113]], [[373, 107], [376, 110], [379, 113]]];
  const drawing = strokesOf(
    { lines: [[[149, 110], [377, 110]]], style: { width: 0.35 } },
    { lines: [...(split ? ticks.flatMap(pieces) : ticks), [[150, 240], [310, 240]]] },
  );
  const index = createDrawnSelectionIndex(drawing, [], [title("4,00", 253, 108)]);
  expect(index.sameStyleNow(index.pick({ x: 175, y: 240 }, 1)!)).toMatchObject({ length: 160 });
});

it("requires the two ticks, while keeping a dimensioned pipe with its own label", () => {
  const number = title("4,00", 253, 108);
  const cote = line(149, 110, 377);
  expect(drawnExclusion(strokes, [number])({style: strokes.styles[0], points: [{x:147,y:107},{x:153,y:113}]})).toBe("Cotation");
  expect(drawnExclusion(strokes, [number])(cote)).toBe("Cotation");
  expect(drawnExclusion(strokes, [number, title("EF DN 16", 200, 125)])(cote)).toBeNull();
  expect(drawnExclusion(strokes, [])(cote)).toBeNull();
});
