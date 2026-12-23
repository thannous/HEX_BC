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
import { loneMinuses } from "./pdf-zone-reader-ocr-minus";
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

describe("loneMinuses", () => {
  // The recognizer's boxes around « 1,00 » and « 1 250,00 », the quantity and the price of a row; `between` is drawn between them.
  function found(between: (ink: ReturnType<ReturnType<typeof createCanvas>["getContext"]>) => void, paper = "white", text = "#444") {
    const canvas = createCanvas(500, 60);
    const ink = canvas.getContext("2d");
    ink.fillStyle = paper;
    ink.fillRect(0, 0, 500, 60);
    ink.fillStyle = text;
    for (const [left, right] of [[20, 80], [380, 480]]) for (let x = left; x < right; x += 12) ink.fillRect(x, 20, 4, 20);
    between(ink);
    const { data } = ink.getImageData(0, 0, 500, 60);
    return loneMinuses({ width: 500, height: 60, rgba: data }, [{ str: "1,00", x: 8, y: 48, w: 84, h: 36, confidence: 1 },
      { str: "1 250,00 €", x: 368, y: 48, w: 124, h: 36, confidence: 1 }]);
  }
  const minus = { str: "-", x: 150, y: 48, w: 9, h: 36, confidence: 0, clipped: false };

  it.each<[string, Parameters<typeof found>]>([
    ["alone", [(ink) => ink.fillRect(150, 29, 9, 3)]],
    ["in bold", [(ink) => ink.fillRect(150, 27, 9, 5)]],
    ["against the column's rule, in a tight line", [(ink) => {
      ink.fillRect(148, 0, 2, 60);
      ink.fillRect(0, 41, 500, 1);
      ink.fillRect(150, 29, 9, 3);
    }]],
    ["in white on a dark line", [(ink) => ink.fillRect(150, 29, 9, 3), "#1f3864", "white"]],
  ])("finds the short stroke printed before an amount, %s, as a word to check", (_, drawn) => {
    expect(found(...drawn)).toEqual([minus]);
  });

  it("takes no column rule, underline, speck or leader line for a minus", () => {
    expect(found(() => undefined)).toEqual([]);
    expect(found((ink) => {
      ink.fillRect(110, 0, 2, 60);
      ink.fillRect(130, 39, 12, 2);
      ink.fillRect(170, 30, 2, 2);
      for (let x = 200; x < 360; x += 18) ink.fillRect(x, 30, 9, 3);
    })).toEqual([]);
  });
});

describe("readDpgfZoneImage", () => {
  it("gives the table reader each word without the recognizer's side margins, and signs the product knows", async () => {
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
        // The library's boxes: the detected region with the recognizer's margins around it.
        const { paddingHorizontal, paddingVertical } = OCR_BOX_PADDING;
        this.onmessage({ data: { tokens: words.map((word) => ({ ...word, x: word.x - paddingHorizontal * word.h, y: word.y + paddingVertical * word.h,
          w: word.w + 2 * paddingHorizontal * word.h, h: word.h * (1 + 2 * paddingVertical) })) } });
      }
    });
    const page = { getViewport: () => ({}), render: () => ({ promise: Promise.resolve(), cancel() {} }) } as unknown as PDFPageProxy;
    const { tokens } = await readDpgfZoneImage(page, { left: 0, top: 0, right: 240, bottom: 60 });
    expect(asked?.content).toBe("price-table");
    expect(tokens.map(({ x, w }) => [x, w].map(Math.round))).toEqual(words.map(({ x, w }) => [x, w].map(Math.round)));
    expect(readDpgfZoneTable(tokens, { left: 0, right: 720 })).toEqual({ headers: rows[0], rows: [["1", "Tube cuivre Ø 16", ...rows[1].slice(2)]] });
  });
});
