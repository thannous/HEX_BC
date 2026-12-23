import { createCanvas } from "@napi-rs/canvas";
import type { PDFPageProxy } from "pdfjs-dist";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readTradeScan } from "./plan-trade-ocr";
import { readPrintedViews } from "./read-printed-views";

const { ocr, ops } = vi.hoisted(() => ({
  ocr: vi.fn(),
  ops: {
    paintImageXObject: 1, paintInlineImageXObject: 2, paintImageXObjectRepeat: 3, paintInlineImageXObjectGroup: 4,
    paintImageMaskXObject: 5, paintImageMaskXObjectGroup: 6, paintImageMaskXObjectRepeat: 7, paintSolidColorImageMask: 8,
  },
}));
vi.mock("pdfjs-dist", () => ({ OPS: ops }));
vi.mock("@/lib/imports/pdf-zone-reader-ocr", () => ({ readPlanSheetImage: ocr, planSheetParts: () => [], openPlanPartReader: vi.fn() }));

const width = 400, height = 220;
const word = (str: string, y: number) => ({
  str, transform: [20, 0, 0, -20, 45, y], width: 150, height: 20,
});
async function read(fnArray: number[], visible: boolean, scanned?: number, contentHash?: () => Promise<string>) {
  const page = {
    pageNumber: 1,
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
  ocr.mockResolvedValue({ width, height, zoom: 1, tokens: scanned ? [token("PLAN RDC", 50), token("ECHELLE 1/" + scanned, 100)] : [] });
  return readPrintedViews(page, canvas as unknown as HTMLCanvasElement, new AbortController().signal, contentHash);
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

  it("reuses the scan across different viewers without carrying over the scale decision", async () => {
    const hash = async () => "6".repeat(64);
    const published = await read([ops.paintImageXObject], true, 50, hash);
    expect(published.views).toMatchObject([{ ratio: null, issue: "Échelles contradictoires" }]);
    const reopened = { pageNumber: 1, userUnit: 1, getViewport: () => ({ width, height }) } as unknown as PDFPageProxy;
    const search = await readTradeScan(reopened, "copy#1", new AbortController().signal, async () => "6".repeat(64));
    expect(search.pieces.map(piece => piece.text)).toEqual(["PLAN RDC", "ECHELLE 1/50"]);
    expect(ocr).toHaveBeenCalledOnce();
    const changed = await read([ops.paintImageXObject], true, 100, async () => "7".repeat(64));
    expect(changed.views).toMatchObject([{ ratio: 100 }]);
    expect(ocr).toHaveBeenCalledTimes(2);
  });

  it("avoids OCR on vector-only pages, and rejects a ratio with no visible ink", async () => {
    expect((await read([], true)).views).toMatchObject([{ ratio: 100 }]);
    expect((await read([], false)).views).toMatchObject([{ ratio: null }]);
    expect(ocr).not.toHaveBeenCalled();
  });
});
