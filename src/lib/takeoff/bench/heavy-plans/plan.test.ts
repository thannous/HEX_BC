import { inflateSync } from "node:zlib";

import { PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { HEAVY_PLANS, heavyPlanContent, heavyPlanPdf, type HeavyPlanSpec } from "./plan";

const SMALL: HeavyPlanSpec = { label: "petit", width: 842, height: 595, segments: 2_000, texts: 50, seed: 5 };

describe("heavy fictional plans", () => {
  it("writes the same bytes for the same spec, and another plan for another seed", () => {
    const first = heavyPlanPdf(SMALL).bytes;
    expect(heavyPlanPdf(SMALL).bytes.equals(first)).toBe(true);
    expect(heavyPlanPdf({ ...SMALL, seed: 6 }).bytes.equals(first)).toBe(false);
  });

  it("draws the segments asked, of every kind, and the texts", () => {
    const { counts } = heavyPlanContent(SMALL);
    const drawn = counts.isolated + counts.polyline + counts.dashed + counts.hatch + counts.curves;
    // A door swing counts its leaf with the isolated segments: a group may end a segment or two past the budget.
    expect(drawn).toBeGreaterThanOrEqual(SMALL.segments);
    expect(drawn).toBeLessThanOrEqual(SMALL.segments + 4);
    expect(Object.values(counts).every((count) => count > 0)).toBe(true);
    expect(counts.texts).toBe(SMALL.texts);
  });

  it("is a PDF of one page, its content deflated, its scan an image of the size asked", async () => {
    const { bytes } = heavyPlanPdf({ ...SMALL, scan: { width: 64, height: 48 } });
    const document = await PDFDocument.load(bytes, { updateMetadata: false });
    expect(document.getPageCount()).toBe(1);
    expect(document.getPage(0).getSize()).toEqual({ width: 842, height: 595 });
    const content = document.context.lookup(document.getPage(0).node.Contents() as never) as PDFRawStream;
    expect(inflateSync(content.contents).toString("latin1")).toContain("/Im0 Do");
    const image = document.context.enumerateIndirectObjects().map(([, object]) => object)
      .find((object): object is PDFRawStream => object instanceof PDFRawStream && object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"))!;
    expect(inflateSync(image.contents)).toHaveLength(64 * 48 * 3);
  });

  it("names the bench's three plans, the third on a scanned background", () => {
    expect(Object.keys(HEAVY_PLANS)).toEqual(["a", "b", "c"]);
    expect(HEAVY_PLANS.c.scan).toEqual({ width: 8000, height: 5600 });
  });
});
