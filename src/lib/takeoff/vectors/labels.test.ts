import { describe, expect, it, vi } from "vitest";

import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import * as geometry from "@/lib/takeoff/vectors/geometry";
import { mergeTextLineRuns, mergeTextLines, readLabelBlocks, stackedLineGroups } from "@/lib/takeoff/vectors/labels";
import * as vocabulary from "@/lib/takeoff/vectors/vocabulary";

const text = (str: string, x: number, y: number): VectorText => ({ str, x, y, height: 10, width: 20, angle: 0 });

describe("printed labels on dense drawings", () => {
  it("keeps the first possible continuation and the corresponding source spans across a column", () => {
    const column = Array.from({ length: 20 }, (_, i) => text("DN", 100, i * 50));
    const size = text("32", 115, 0); // exactly half a height before the end
    const input = [...column, size];
    const records = mergeTextLineRuns(input);
    expect(records.map(({ line }) => line)).toEqual(mergeTextLines(input));
    expect(records[0].line.str).toBe("DN32");
    expect(records[0].runs).toEqual([{ text: column[0], start: 0, end: 2 }, { text: size, start: 2, end: 4 }]);
    expect(records[0].runs[1].text).toBe(size);
    expect(records[1].line).not.toBe(column[1]);
  });

  it("keeps the inclusive stack spacing across a row without crossing a new label", () => {
    const row = Array.from({ length: 20 }, (_, i) => text("EU", i * 50, 0));
    const lines = [...row, text("PVC DN 40", 0, 9), text("EF", 50, 9), text("PVC", 100, 8.9999)];
    const groups = stackedLineGroups(lines, (entry) => entry.str === "EF");
    expect(groups.slice(0, 3)).toEqual([[0, 20], [1], [2]]);
    expect(groups.slice(-2)).toEqual([[21], [22]]);
  });

  it("marks different labels at exactly 30% shared area and leaves equal or disjoint ones alone", () => {
    const input = [
      text("EF", 0, 0), text("EU", 0, 7),
      text("EF", 60, 0), text("EU", 60, 7.000001),
      text("EF", 120, 0), text("EF", 120, 7),
    ];
    expect(readLabelBlocks(input).map((b) => b.superposed)).toEqual([true, true, false, false, false, false]);
  });

  it("bounds area and vocabulary work on a list of separate labels and keeps independent results", () => {
    const input = Array.from({ length: 48 }, (_, i) => text(i % 2 ? "EU DN 40" : "EF DN 32", i * 70, 0));
    const areas = vi.spyOn(geometry, "boxArea");
    const parse = vi.spyOn(vocabulary, "parsePipeLabel");
    try {
      const blocks = readLabelBlocks(input);
      expect(blocks).toHaveLength(input.length);
      expect(blocks[0].label).toEqual(blocks[2].label);
      expect(blocks[0].label).not.toBe(blocks[2].label);
      expect(areas.mock.calls.length).toBeLessThanOrEqual(input.length);
      expect(parse.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      areas.mockRestore();
      parse.mockRestore();
    }
  });
});
