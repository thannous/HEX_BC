// Verified buffers and split ink recognition from OpenTakeoff v1.0.16 (AGPL-3.0),
// ocr/workerCore.ts (fd3f1df71f5a781ad4a99c9220c655547704e0dd) and
// ocr/splitRecognize.ts (19b6105d9c16823c51eb2203e2ad002634b467d8). The same
// blobs were published under Apache-2.0 at 84c7f48e458f6cd74f694e3a970dd011c73a8f2e.
// The adaptation uses that grant.
// Copyright 2026 Kentucky AI and the OpenTakeoff contributors.
// MergeOne changes: fixed same-origin Latin models, one selection per worker and
// cell positions rather than joined text lines.
import type { OcrReply, ZoneRaster } from "./pdf-zone-reader-ocr";
import type { ZoneToken } from "./pdf-zone-reader-layout";
import { inkToGray } from "./pdf-zone-reader-ocr-ink";

const MODEL_BASE = "/assets/dpgf-ocr/ppocrv5-latin-v1/";
const OCR_MAX_SIDE = 4096;
const MODEL_ASSETS = {
  detection: ["det.onnx", 4_826_518, "a431985659dc921974177a95adcfbb90fd9e51989a5e04d70d0b75f597b6e61d"],
  recognition: ["rec.onnx", 8_042_023, "7888113072263cb471b93f66dd5e2ad70548dc526fa1ace760d0d973dd121498"],
  charactersDictionary: ["dict.txt", 2616, "ccbcc45730b3fbbd9050c5bc74db6a99067141ef1035e3d14889a84a6b9b1aff"],
} as const;

async function readModel([file, size, expected]: (typeof MODEL_ASSETS)[keyof typeof MODEL_ASSETS]) {
  const response = await fetch(new URL(MODEL_BASE + file, self.location.origin), {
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

async function recognize(raster: ZoneRaster): Promise<ZoneToken[]> {
  const [{ env }, detection, recognition, charactersDictionary] = await Promise.all([
    import("onnxruntime-web"), readModel(MODEL_ASSETS.detection), readModel(MODEL_ASSETS.recognition),
    readModel(MODEL_ASSETS.charactersDictionary),
  ]);
  // ppu assigns a CDN default on import if wasmPaths has not already been set.
  env.wasm.wasmPaths = {
    mjs: new URL("onnxruntime-web/ort-wasm-simd-threaded.mjs", import.meta.url).href,
    wasm: new URL("onnxruntime-web/ort-wasm-simd-threaded.wasm", import.meta.url).href,
  };
  env.wasm.numThreads = 1;
  env.wasm.proxy = false;
  const { PaddleOcrService } = await import("ppu-paddle-ocr/web");
  class ZoneOcr extends PaddleOcrService {
    async recognizeBoxes(original: OffscreenCanvas, ink: OffscreenCanvas) {
      if (!this.detector || !this.recognitor) throw new Error("Le lecteur OCR n’est pas initialisé.");
      const boxes = await this.detector.run(original);
      return this.recognitor.run(ink, boxes, this.options.recognition?.charactersDictionary, "per-box", {
        minimumConfidence: 0.4, recBatchSize: 1,
      });
    }
  }
  const service = new ZoneOcr({
    model: { detection, recognition, charactersDictionary },
    detection: { paddingVertical: 0.4, paddingHorizontal: 0.6, maxSideLength: OCR_MAX_SIDE },
    recognition: { charactersDictionary: [], maxCropSourceSideLength: OCR_MAX_SIDE, strategy: "per-box", recBatchSize: 1 },
    session: { logSeverityLevel: 3, executionProviders: ["wasm"] },
  });
  try {
    await service.initialize();
    const original = makeCanvas(raster);
    const ink = inkToGray(raster.rgba) ? makeCanvas(raster) : original;
    const results = await service.recognizeBoxes(original, ink);
    return results.flatMap(({ text, box, confidence }) => {
      if (!text.trim() || ![box.x, box.y, box.width, box.height].every(Number.isFinite) || !(box.width > 0) || !(box.height > 0)) {
        return [];
      }
      const clipped = box.x < 1 || box.y < 1 || box.x + box.width > raster.width - 1 || box.y + box.height > raster.height - 1;
      return [{ str: text, x: box.x, y: box.y + box.height, w: box.width, h: box.height, confidence, clipped }];
    });
  } finally {
    await service.destroy();
  }
}

self.onmessage = ({ data }: MessageEvent<ZoneRaster>) => {
  void recognize(data).then(
    (tokens) => self.postMessage({ tokens } satisfies OcrReply),
    (error: unknown) => self.postMessage({ error: error instanceof Error ? error.message : "Erreur OCR." } satisfies OcrReply),
  );
};
