// Verified buffers and split ink recognition from OpenTakeoff v1.0.16 (AGPL-3.0),
// ocr/workerCore.ts (fd3f1df71f5a781ad4a99c9220c655547704e0dd) and
// ocr/splitRecognize.ts (19b6105d9c16823c51eb2203e2ad002634b467d8). The same
// blobs were published under Apache-2.0 at 84c7f48e458f6cd74f694e3a970dd011c73a8f2e.
// The adaptation uses that grant.
// Copyright 2026 Kentucky AI and the OpenTakeoff contributors.
// MergeOne changes: fixed same-origin models, kept for the worker's next image,
// and cell positions rather than joined text lines.
import type { OcrReply, OcrRequest, ZoneRaster } from "./pdf-zone-reader-ocr";
import type { ZoneToken } from "./pdf-zone-reader-layout";
import { inkToGray } from "./pdf-zone-reader-ocr-ink";
import { cutTextMap, foundOrFailed } from "./pdf-zone-reader-ocr-map";
import { loneMinuses } from "./pdf-zone-reader-ocr-minus";
import { OCR_BOX_PADDING, OCR_MODELS, type OcrModelName } from "./pdf-zone-reader-ocr-models";

const OCR_MAX_SIDE = 4096;

async function readModel(name: OcrModelName, part: "detection" | "recognition" | "charactersDictionary") {
  const { directory, assets } = OCR_MODELS[name];
  const [file, size, expected] = assets[part];
  const response = await fetch(new URL("/" + directory + file, self.location.origin), {
    mode: "same-origin", redirect: "error", credentials: "omit",
  });
  if (!response.ok) throw new Error(`Le modèle OCR est indisponible (${response.status}).`);
  const data = await response.arrayBuffer();
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  const actual = Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (data.byteLength !== size || actual !== expected) throw new Error("L’intégrité du modèle OCR n’a pas pu être vérifiée.");
  return data;
}

function makeCanvas({ width, height, rgba }: ZoneRaster) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Le navigateur ne permet pas la lecture d’image dans un worker.");
  context.putImageData(new ImageData(rgba, width, height), 0, 0);
  return canvas;
}

async function loadReader() {
  const model = "v6-small";
  const [{ env }, detection, recognition, charactersDictionary] = await Promise.all([
    import("onnxruntime-web"), readModel(model, "detection"), readModel(model, "recognition"),
    readModel(model, "charactersDictionary"),
  ]);
  // ppu assigns a CDN default on import if wasmPaths has not already been set.
  env.wasm.wasmPaths = {
    mjs: new URL("onnxruntime-web/ort-wasm-simd-threaded.mjs", import.meta.url).href,
    wasm: new URL("onnxruntime-web/ort-wasm-simd-threaded.wasm", import.meta.url).href,
  };
  env.wasm.numThreads = 1;
  env.wasm.proxy = false;
  const { PaddleOcrService } = await import("ppu-paddle-ocr/web");
  // Not named `recognizeBoxes`: ppu 6.12 has its own, which reads given boxes
  // on one image with no confidence floor.
  class ZoneOcr extends PaddleOcrService {
    async start() {
      await this.initialize();
      if (!this.detector) throw new Error("Le lecteur OCR n’est pas initialisé.");
      const { textThreshold } = OCR_MODELS[model];
      if (textThreshold !== undefined) cutTextMap(this.detector, textThreshold);
    }
    async readInkInOriginalBoxes(original: OffscreenCanvas, ink: OffscreenCanvas) {
      if (!this.detector || !this.recognitor) throw new Error("Le lecteur OCR n’est pas initialisé.");
      const { detector, recognitor } = this;
      const boxes = await foundOrFailed(() => detector.run(original));
      return foundOrFailed(() => recognitor.run(ink, boxes, this.options.recognition?.charactersDictionary, "per-box", {
        minimumConfidence: 0.4, recBatchSize: 1,
      }));
    }
  }
  const service = new ZoneOcr({
    model: { detection, recognition, charactersDictionary },
    detection: { ...OCR_BOX_PADDING, maxSideLength: OCR_MAX_SIDE },
    recognition: { charactersDictionary: [], maxCropSourceSideLength: OCR_MAX_SIDE, strategy: "per-box", recBatchSize: 1 },
    session: { logSeverityLevel: 3, executionProviders: ["wasm"] },
  });
  await service.start();
  return service;
}

/** The models stay loaded for the next image. Closing the worker frees them. */
let reader: ReturnType<typeof loadReader> | undefined;

async function recognize({ content, ...raster }: OcrRequest): Promise<ZoneToken[]> {
  const service = await (reader ??= loadReader());
  const original = makeCanvas(raster);
  const ink = inkToGray(raster.rgba) ? makeCanvas(raster) : original;
  const results = await service.readInkInOriginalBoxes(original, ink);
  const tokens = results.flatMap(({ text, box, confidence }): ZoneToken[] => {
    if (!text.trim() || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || !(box.width > 0) || !(box.height > 0)) {
      return [];
    }
    const clipped = box.x < 1 || box.y < 1 || box.x + box.width > raster.width - 1 || box.y + box.height > raster.height - 1;
    return [{ str: text, x: box.x, y: box.y + box.height, w: box.width, h: box.height, confidence, clipped }];
  });
  return content === "price-table" ? [...tokens, ...loneMinuses(raster, tokens)] : tokens;
}

self.onmessage = ({ data }: MessageEvent<OcrRequest>) => {
  void recognize(data).then(
    (tokens) => self.postMessage({ tokens } satisfies OcrReply),
    (error: unknown) => self.postMessage({ error: error instanceof Error ? error.message : "Erreur OCR." } satisfies OcrReply),
  );
};
