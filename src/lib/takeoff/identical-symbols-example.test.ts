import { beforeEach, expect, it, vi } from "vitest";

import { indexSymbolPage } from "./bench/count-pins/symbols";
import { vectorSymbolHitsInSlices } from "./count-marks-symbol-vector";
import { identicalSymbolsInBox, symbolNeighbourhood } from "./identical-symbols-match";
import type { VectorPageExtraction } from "./vectors/extraction";

vi.mock("./count-marks-symbol-vector", { spy: true });

// The example framed, a 20 pt square with its stem on a page of 1000 pt: [0.10, 0.12] × [0.20, 0.22].
const page = { width: 1000, height: 1000, page: 1, layers: [], texts: [], groups: [{ layer: null, color: "#000000" }],
  paths: [{ group: 0, start: 0, count: 4, closed: true }, { group: 0, start: 4, count: 2, closed: false }],
  points: Float32Array.from([100, 200, 120, 200, 120, 220, 100, 220, 110, 204, 110, 216]) } as unknown as VectorPageExtraction;
const EXAMPLE = { x0: 0.1, y0: 0.2, x1: 0.12, y1: 0.22 };

type Hits = Awaited<ReturnType<typeof vectorSymbolHitsInSlices>>;
const hit = (x: number, y: number, doubts: string[], half = 10) =>
  ({ x, y, box: { x0: x - half, y0: y - half, x1: x + half, y1: y + half }, doubts, confidence: doubts.length ? 0.5 : 1, method: "symbol_vector" });
const answer = (hits: ReturnType<typeof hit>[], limited = false) => ({ hits, limited, setAside: 0 }) as unknown as Hits;

/** The same answer of the matcher, through the reader of the whole page and the one by zones. */
async function both(found: Hits) {
  vi.mocked(vectorSymbolHitsInSlices).mockResolvedValue(found);
  const vector = { page, index: indexSymbolPage(page), area: symbolNeighbourhood(page), onInstallation: null };
  const box = { x0: 0.095, y0: 0.195, x1: 0.125, y1: 0.225 };
  const whole = await identicalSymbolsInBox(vector, box, Infinity);
  const zones = await identicalSymbolsInBox({ ...vector, matchZones: async () => found }, box, Infinity);
  expect(vectorSymbolHitsInSlices).toHaveBeenCalledOnce();
  expect(zones).toEqual(whole);
  return whole!;
}
const shown = (reading: Awaited<ReturnType<typeof both>>) => reading.occurrences.map(({ box, doubts }) =>
  [Math.round(500 * (box.x0 + box.x1)), Math.round(500 * (box.y0 + box.y1)), doubts ?? []]);

beforeEach(() => vi.mocked(vectorSymbolHitsInSlices).mockReset());

it("shows the example once when the only copy found is a question at its own place, with its doubt", async () => {
  const reading = await both(answer([hit(110, 210, ["pen"])]));
  expect(shown(reading)).toEqual([[110, 210, ["pen"]]]);
  expect(reading.example!.x0).toBeCloseTo(EXAMPLE.x0);
  expect(reading.example!.y1).toBeCloseTo(EXAMPLE.y1);
  expect(reading.status).toBe("vector");
});

it("keeps the example first, the other questions and the partial answer", async () => {
  const reading = await both(answer([hit(510, 110, []), hit(110, 210, ["pen"]), hit(310, 110, ["fill"])], true));
  expect(shown(reading)).toEqual([[110, 210, ["pen"]], [510, 110, []], [310, 110, ["fill"]]]);
  expect(reading.status).toBe("limited");
});

it("keeps a smaller drawing inside the example as another question", async () => {
  const reading = await both(answer([hit(110, 210, ["size"], 4)]));
  expect(shown(reading)).toEqual([[110, 210, []], [110, 210, ["size"]]]);
});

it("does not ask about the example again when it is counted", async () => {
  expect(shown(await both(answer([hit(110, 210, []), hit(110, 210, ["pen"])])))).toEqual([[110, 210, []]]);
});
