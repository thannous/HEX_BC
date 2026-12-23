import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Canvas, createCanvas, GlobalFonts } from "@napi-rs/canvas";
import * as ort from "onnxruntime-web";
import type { PDFPageProxy } from "pdfjs-dist";
import { setPlatform } from "ppu-ocv/canvas-web";
import { DetectionService } from "ppu-paddle-ocr/web";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readDpgfZoneTable, type ZoneToken } from "./pdf-zone-reader-layout";
import { readDpgfZoneImage, type OcrReply, type OcrRequest } from "./pdf-zone-reader-ocr";
import { cutTextMap } from "./pdf-zone-reader-ocr-map";
import { OCR_BOX_PADDING, OCR_MODELS } from "./pdf-zone-reader-ocr-models";

vi.mock("pdfjs-dist", async () => await import("pdfjs-dist/legacy/build/pdf.mjs"));

afterEach(() => vi.unstubAllGlobals());

const modelFile = (model: keyof typeof OCR_MODELS, file: string) =>
  readFileSync(join(process.cwd(), "public", OCR_MODELS[model].directory, file));

describe("the OCR models", () => {
  it.each(["v6-small", "v5-latin"] as const)("%s is served with the size and the sha256 its readers check", (model) => {
    for (const [file, size, sha256] of Object.values(OCR_MODELS[model].assets)) {
      const data = modelFile(model, file);
      expect([file, data.byteLength, createHash("sha256").update(data).digest("hex")]).toEqual([file, size, sha256]);
    }
  });

  it("boxes neighbouring words apart with PP-OCRv6's own threshold, and together without it", async () => {
    GlobalFonts.registerFromPath(join(process.cwd(), "node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf"), "Bench Sans");
    setPlatform({ createCanvas: (width: number, height: number) => createCanvas(width, height),
      isCanvas: (value: unknown) => value instanceof Canvas } as never);
    const canvas = createCanvas(960, 160);
    const ink = canvas.getContext("2d");
    ink.fillStyle = "white";
    ink.fillRect(0, 0, 960, 160);
    ink.fillStyle = "black";
    ink.font = "30px Bench Sans";
    const words = ["Unité", "Quantité", "Prix", "Total"];
    let x = 40;
    for (const word of words) {
      ink.fillText(word, x, 90);
      x += ink.measureText(word).width + 70;
    }
    ort.env.wasm.numThreads = 1;
    const session = await ort.InferenceSession.create(modelFile("v6-small", "det.onnx"), { executionProviders: ["wasm"], logSeverityLevel: 3 });
    try {
      const detector = new DetectionService(session, { ...OCR_BOX_PADDING, maxSideLength: 4096 });
      expect((await detector.run(canvas as never)).length).toBeLessThan(words.length);
      cutTextMap(detector, OCR_MODELS["v6-small"].textThreshold!);
      expect(await detector.run(canvas as never)).toHaveLength(words.length);
    } finally {
      await session.release();
    }
  });
});

describe("readDpgfZoneImage", () => {
  it("gives the table reader each word at its own width, and diameters the product knows", async () => {
    const at = [40, 100, 330, 392, 470, 580];
    const rows = [["N°", "Désignation", "Unité", "Quantité", "Prix unitaire", "Total HT"], ["1", "Tube cuivre ∅ 16", "ml", "12,50", "98,76", "1 234,50"]];
    const words = rows.flatMap((row, i) => row.map((str, j): ZoneToken => ({ str, x: at[j], y: 40 + 40 * i, w: 6.5 * str.length, h: 12, confidence: 0.97 })));
    let asked: OcrRequest | undefined;
    vi.stubGlobal("document", { createElement: () => createCanvas(1, 1) });
    vi.stubGlobal("Worker", class {
      onmessage!: (message: { data: OcrReply }) => void;
      terminate() {}
      postMessage(request: OcrRequest) {
        asked = request;
        // The library's boxes: the text's height and width with the recognizer's margins around them.
        const { paddingHorizontal, paddingVertical } = OCR_BOX_PADDING;
        this.onmessage({ data: { tokens: words.map((word) => ({ ...word, x: word.x - paddingHorizontal * word.h, y: word.y + paddingVertical * word.h,
          w: word.w + 2 * paddingHorizontal * word.h, h: word.h * (1 + 2 * paddingVertical) })) } });
      }
    });
    const page = { getViewport: () => ({}), render: () => ({ promise: Promise.resolve(), cancel() {} }) } as unknown as PDFPageProxy;
    const { tokens } = await readDpgfZoneImage(page, { left: 0, top: 0, right: 240, bottom: 60 });
    expect(asked?.model).toBe("v6-small");
    expect(tokens.map(({ x, w }) => [x, w].map(Math.round))).toEqual(words.map(({ x, w }) => [x, w].map(Math.round)));
    expect(readDpgfZoneTable(tokens, { left: 0, right: 720 })).toEqual({ headers: rows[0], rows: [["1", "Tube cuivre Ø 16", ...rows[1].slice(2)]] });
  });
});
