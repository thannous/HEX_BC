import { createCanvas } from "@napi-rs/canvas";
import type { PDFPageProxy } from "pdfjs-dist";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readPrintedViews } from "./read-printed-views";

const { ocr, ops } = vi.hoisted(() => ({
  ocr: vi.fn(),
  ops: {
    paintImageXObject: 1, paintInlineImageXObject: 2, paintImageXObjectRepeat: 3, paintInlineImageXObjectGroup: 4,
    paintImageMaskXObject: 5, paintImageMaskXObjectGroup: 6, paintImageMaskXObjectRepeat: 7, paintSolidColorImageMask: 8,
  },
}));
vi.mock("pdfjs-dist", () => ({ OPS: ops }));
vi.mock("@/lib/imports/pdf-zone-reader-ocr", () => ({ readPlanSheetImage: ocr }));

const width = 400, height = 220;
const word = (str: string, y: number) => ({
  str, transform: [20, 0, 0, -20, 45, y], width: 150, height: 20,
});
async function read(fnArray: number[], visible: boolean, scanned?: number) {
  const page = {
    getViewport: () => ({ width, height, transform: [1, 0, 0, 1, 0, 0], convertToViewportPoint: (x: number, y: number) => [x, y] }),
    userUnit: 1,
    getTextContent: async () => ({ items: [word("PLAN RDC", 50), word("ECHELLE 1/100", 100)] }),
    getOperatorList: async () => ({ fnArray }),
  } as unknown as PDFPageProxy;
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext("2d");
  ctx.lineWidth = 2;
  ctx.strokeRect(10, 10, 380, 200);
  ctx.font = "20px sans-serif";
  ctx.fillText("PLAN RDC", 45, 50);
  if (visible) ctx.fillText("ECHELLE 1/" + (scanned ?? 100), 45, 100);
  vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
  const token = (str: string, y: number) => ({ str, x: 45, y, w: 150, h: 20, confidence: 0.99 });
  ocr.mockResolvedValue({ width, height, tokens: scanned ? [token("PLAN RDC", 50), token("ECHELLE 1/" + scanned, 100)] : [] });
  return readPrintedViews(page, canvas as unknown as HTMLCanvasElement, new AbortController().signal);
}

afterEach(() => {
  vi.unstubAllGlobals();
  ocr.mockReset();
});

describe("readPrintedViews", () => {
  it.each(Object.keys(ops) as (keyof typeof ops)[])("checks a complete text layer against the rendered %s", async op => {
    const { views } = await read([ops[op]], true, 50);
    expect(ocr).toHaveBeenCalledTimes(1);
    expect(views).toMatchObject([{ ratio: null, issue: "Échelles contradictoires" }]);
  });

  it("retains a corroborated mention but no invisible searchable text on a scan", async () => {
    expect((await read([ops.paintImageXObject], true, 100)).views).toMatchObject([{ ratio: 100 }]);
    expect((await read([ops.paintImageXObject], false)).views).toMatchObject([{ ratio: null }]);
  });

  it("avoids OCR on vector-only pages, and rejects a ratio with no visible ink", async () => {
    expect((await read([], true)).views).toMatchObject([{ ratio: 100 }]);
    expect((await read([], false)).views).toMatchObject([{ ratio: null }]);
    expect(ocr).not.toHaveBeenCalled();
  });
});
