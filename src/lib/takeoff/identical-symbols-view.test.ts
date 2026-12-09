import { describe, expect, it } from "vitest";

import type { IdenticalSymbolsResponse } from "./identical-symbols-contracts";
import { identicalSymbolAt, identicalSymbolRing, identicalSymbolsOffscreen, identicalSymbolsShown } from "./identical-symbols-view";

const copy = (x: number, y: number, legend = false) => ({ box: { x0: x - 0.01, y0: y - 0.01, x1: x + 0.01, y1: y + 0.01 }, legend });

describe("where the copies are", () => {
  // The highlight computes its rings from these arrays: new ones at each render (each step of a pan) computed them again.
  it("gives the same copies, counted and of a legend, for the same answer, and new ones for another", () => {
    const answer = { status: "complete", occurrences: [copy(0.2, 0.2), copy(0.4, 0.4, true), copy(0.6, 0.6)] } as unknown as
      IdenticalSymbolsResponse;
    const shown = identicalSymbolsShown(answer);
    expect(shown.counted).toHaveLength(2);
    expect(shown.legend).toHaveLength(1);
    expect(identicalSymbolsShown(answer)).toBe(shown);
    expect(identicalSymbolsShown({ ...answer }).counted).not.toBe(shown.counted);
  });

  it("draws a ring around a tiny copy no smaller than its minimum, and around a large one with a quarter of its size", () => {
    const page = { width: 1000, height: 1000 };
    const tiny = identicalSymbolRing({ x0: 0.5, y0: 0.5, x1: 0.501, y1: 0.501 }, page, { pad: 4, min: 16 });
    expect(Math.min(tiny.width, tiny.height)).toBeGreaterThanOrEqual(16);
    const large = identicalSymbolRing({ x0: 0.4, y0: 0.4, x1: 0.48, y1: 0.48 }, page, { pad: 4, min: 16 });
    expect(large.width).toBeCloseTo(80 + 2 * 20);
  });

  it("tells the copies beyond each edge of what is seen, and which of them is nearest", () => {
    const counted = [copy(0.5, 0.5), copy(0.5, 0.05), copy(0.5, 0.02), copy(0.95, 0.5)];
    const edges = identicalSymbolsOffscreen(counted, { x0: 0.25, y0: 0.25, x1: 0.75, y1: 0.75 });
    expect(edges).toEqual([{ edge: "top", count: 2, nearest: 1 }, { edge: "right", count: 1, nearest: 3 }]);
    expect(identicalSymbolsOffscreen(counted, { x0: 0, y0: 0, x1: 1, y1: 1 })).toEqual([]);
  });

  it("finds the copy under a point", () => {
    const counted = [copy(0.5, 0.5), copy(0.2, 0.2)];
    expect(identicalSymbolAt(counted, { x: 0.2, y: 0.205 }, 0)).toBe(1);
    expect(identicalSymbolAt(counted, { x: 0.3, y: 0.3 }, 0)).toBe(-1);
  });
});

it("counts the copies without doubt, visits the doubtful after them, and keeps the legend's and the announced apart", () => {
  const doubtful = { ...copy(0.7, 0.7), doubts: ["size" as const] };
  const shown = identicalSymbolsShown({ status: "vector", example: null, elapsedMs: 1, setAside: 2, unpresented: 5,
    occurrences: [copy(0.5, 0.5), doubtful, copy(0.2, 0.2), copy(0.9, 0.1, true)] });
  expect(shown.counted).toHaveLength(2);
  expect(shown.doubtful).toEqual([doubtful]);
  expect(shown.visited.at(-1)).toBe(doubtful);
  expect(shown.legend).toHaveLength(1);
  expect([shown.setAside, shown.unpresented, shown.partial]).toEqual([2, 5, false]);
});
