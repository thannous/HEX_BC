import { expect, it } from "vitest";
import { drawnExclusion } from "./drawn-exclusion";
import { strokesOf, type Pt } from "./drawn-selection.test-utils";

const title = (str: string, x: number, y: number) => ({ str, x, y, angle: 0, height: 8, width: 30 });
const rect: Pt[] = [[500, 300], [720, 300], [720, 450], [500, 450], [500, 300]];
const strokes = strokesOf({ lines: [rect, [[150, 110], [376, 110]], [[147, 107], [153, 113]], [[373, 107], [379, 113]]] });
const line = (x: number, y: number, x1: number) => ({ style: strokes.styles[0], points: [{ x, y }, { x: x1, y }] });

it.each(["Détail A", "Cartouche", "Légende", "Synoptique"])("isolates the frame titled %s, not an isolated branch", name => {
  const reason = drawnExclusion(strokes, [title(name, 510, 325)]);
  expect(reason(line(520, 400, 690))).toBeTruthy();
  expect(reason(line(490, 400, 690))).toBeNull();
  expect(reason(line(780, 400, 818))).toBeNull();
});

it("requires the two ticks, while keeping a dimensioned pipe with its own label", () => {
  const number = title("4,00", 253, 108);
  const cote = line(150, 110, 376);
  expect(drawnExclusion(strokes, [number])(cote)).toBe("Cotation");
  expect(drawnExclusion(strokes, [number, title("EF DN 16", 200, 125)])(cote)).toBeNull();
  expect(drawnExclusion(strokes, [])(cote)).toBeNull();
});
