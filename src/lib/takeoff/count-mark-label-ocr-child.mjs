// The OCR child process of the label locator (count-mark-label-ocr-server.ts runs this file with Node): it reads the words
// printed inside the raster images of one PDF page. Input: a JSON argument, the PDF on stdin; output: one marked JSON line.
// Plain JavaScript run by Node itself, so that no bundler rewrites it; its helpers are exported for the tests.

/**
 * The images of an operator list worth reading, the sharpest (then the largest) first: each image paint's unit square
 * through the current matrix and the viewport's transform (scale 1, the page's rotation), as its bounding rectangle in
 * visible-page points. Images under `minSidePt` on their shorter side, page-sized images (a scan) and images under
 * `minSourceDpi` (a coarse raster, a table pasted at 72 dpi: its words read poorly and its text is no fixture's label) are
 * left out.
 *
 * @param {ArrayLike<number>} fnArray
 * @param {ArrayLike<unknown>} argsArray
 * @param {Record<"save" | "restore" | "transform" | "paintFormXObjectBegin" | "paintFormXObjectEnd" | "paintImageXObject" | "paintInlineImageXObject", number>} ops
 * @param {readonly number[]} viewportTransform
 * @param {{ width: number, height: number }} page
 * @param {{ minSidePt: number, maxPageShare: number, minSourceDpi: number, maxImages: number }} limits
 * @returns {Array<{ op: number, x0: number, y0: number, x1: number, y1: number, pixelWidth: number, pixelHeight: number, sourceDpi: number }>}
 */
export function ocrImagePlacements(fnArray, argsArray, ops, viewportTransform, page, limits) {
  const multiply = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  let current = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const found = [];
  for (let index = 0; index < fnArray.length; index += 1) {
    const fn = fnArray[index];
    const args = argsArray[index];
    if (fn === ops.save) stack.push(current);
    else if (fn === ops.restore) current = stack.pop() ?? current;
    else if (fn === ops.transform && args) current = multiply(current, args);
    else if (fn === ops.paintFormXObjectBegin) {
      stack.push(current);
      const matrix = args?.[0];
      if (matrix && matrix.length === 6) current = multiply(current, Array.from(matrix));
    } else if (fn === ops.paintFormXObjectEnd) current = stack.pop() ?? current;
    else if ((fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject) && args) {
      const image = args[0];
      const pixelWidth = Number(typeof image === "object" && image ? image.width : args[1]);
      const pixelHeight = Number(typeof image === "object" && image ? image.height : args[2]);
      if (!(pixelWidth > 0) || !(pixelHeight > 0)) continue;
      const m = multiply(viewportTransform, current);
      const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]];
      const ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]];
      const x0 = Math.max(0, Math.min(xs[0], xs[1], xs[2], xs[3])), y0 = Math.max(0, Math.min(ys[0], ys[1], ys[2], ys[3]));
      const x1 = Math.min(page.width, Math.max(xs[0], xs[1], xs[2], xs[3]));
      const y1 = Math.min(page.height, Math.max(ys[0], ys[1], ys[2], ys[3]));
      const width = x1 - x0, height = y1 - y0;
      if (!(Math.min(width, height) >= limits.minSidePt) || width * height >= limits.maxPageShare * page.width * page.height) continue;
      // The image's own sides on the page (a turned image keeps its pixel rows along its own side).
      const side = (dx, dy) => Math.hypot(dx, dy);
      const sourceDpi = Math.min(pixelWidth / (side(m[0], m[1]) / 72), pixelHeight / (side(m[2], m[3]) / 72));
      if (!(sourceDpi >= limits.minSourceDpi)) continue;
      found.push({ op: index, x0, y0, x1, y1, pixelWidth, pixelHeight, sourceDpi });
    }
  }
  return found.sort((left, right) => right.sourceDpi - left.sourceDpi
    || (right.x1 - right.x0) * (right.y1 - right.y0) - (left.x1 - left.x0) * (left.y1 - left.y0)).slice(0, limits.maxImages);
}

/**
 * The scale (pixels per point) an image's place is rendered at: `dpi`, lowered so no side passes the cap.
 * @param {{ x0: number, y0: number, x1: number, y1: number }} placement
 * @param {number} dpi
 * @param {number} maxSidePx
 */
export function ocrRenderScale(placement, dpi, maxSidePx) {
  return Math.min(dpi / 72, maxSidePx / Math.max(placement.x1 - placement.x0, placement.y1 - placement.y0, 1));
}

/**
 * The letter of a sanitary « TYPE » schematic: the word « TYPE: » is printed in black and its letter follows in a thin
 * coloured circle that the page's OCR pass misses. A word whose text ends with TYPE (a colon allowed) points at it; a word
 * that already carries its letter (« TYPE: E ») gives it.
 * @param {string} text
 * @returns {{ letter: string | null } | null}
 */
export function typeWordLetter(text) {
  const folded = String(text).trim().toUpperCase();
  const carried = /(?:^|\s)TYPE\s*:?\s*([A-Z])$/.exec(folded);
  if (carried) return { letter: carried[1] };
  return /(?:^|\s)TYPE\s*:?$/.test(folded) ? { letter: null } : null;
}

/**
 * Where the circled letter stands in the render, from the box of its « TYPE: » word (render pixels): just right of the
 * word, three word heights wide and two high around the word's middle, inside the canvas. Null when nothing is left.
 * @param {{ x: number, y: number, width: number, height: number }} box
 * @param {{ width: number, height: number }} canvas
 */
export function schematicLetterCrop(box, canvas) {
  const height = box.height;
  const x0 = Math.max(0, Math.floor(box.x + box.width)), x1 = Math.min(canvas.width, Math.ceil(box.x + box.width + 3 * height));
  const middle = box.y + height / 2;
  const y0 = Math.max(0, Math.floor(middle - height)), y1 = Math.min(canvas.height, Math.ceil(middle + height));
  return x1 - x0 >= 4 && y1 - y0 >= 4 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

/**
 * Every pixel that is not white turns black, any other white (RGBA, in place): the cyan letter and its circle read as ink.
 * @param {Uint8ClampedArray | Uint8Array} data
 * @param {number} [whiteFrom] the smallest channel value a white pixel keeps on every channel
 */
export function recolourToBlack(data, whiteFrom = 230) {
  for (let index = 0; index + 3 < data.length; index += 4) {
    const white = data[index + 3] < 16 || Math.min(data[index], data[index + 1], data[index + 2]) >= whiteFrom;
    const value = white ? 255 : 0;
    data[index] = value;
    data[index + 1] = value;
    data[index + 2] = value;
    data[index + 3] = 255;
  }
  return data;
}

/**
 * The ink that touches the crop's border is not the letter (its circle cut by the crop, the end of the word « TYPE: »):
 * it turns white, so that the letter stands alone (RGBA after recolourToBlack, in place).
 * @param {Uint8ClampedArray | Uint8Array} data
 * @param {number} width
 * @param {number} height
 */
export function clearBorderInk(data, width, height) {
  const stack = [];
  const ink = (x, y) => data[(y * width + x) * 4] === 0;
  for (let x = 0; x < width; x += 1) stack.push([x, 0], [x, height - 1]);
  for (let y = 0; y < height; y += 1) stack.push([0, y], [width - 1, y]);
  while (stack.length) {
    const [x, y] = stack.pop();
    if (x < 0 || y < 0 || x >= width || y >= height || !ink(x, y)) continue;
    const index = (y * width + x) * 4;
    data[index] = data[index + 1] = data[index + 2] = 255;
    stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
  }
  return data;
}

/**
 * The one letter A–Z a recognition gave, its circle's traces and punctuation left aside; null otherwise.
 * @param {string} text
 */
export function acceptedLetter(text) {
  const kept = String(text).toUpperCase().replace(/[\s:;.,'"`°()[\]{}|\\/_-]/g, "");
  return /^[A-Z]$/.test(kept) ? kept : null;
}

/**
 * The letter of one rendered schematic, from its words: the first « TYPE » word whose letter reads, by its own text or by
 * recognising the recoloured area right of it (`recognise` gets a canvas and gives the texts it read). Null when none reads.
 * @param {Array<{ text: string, box: { x: number, y: number, width: number, height: number } }>} words
 * @param {{ width: number, height: number, getContext: (kind: "2d") => any }} canvas
 * @param {(crop: any) => Promise<string[]>} recognise
 * @param {(width: number, height: number) => any} createCanvas
 */
export async function schematicLetter(words, canvas, recognise, createCanvas) {
  for (const word of words) {
    const found = typeWordLetter(word.text);
    if (!found) continue;
    if (found.letter) return found.letter;
    const crop = schematicLetterCrop(word.box, canvas);
    if (!crop) continue;
    const pixels = canvas.getContext("2d").getImageData(crop.x, crop.y, crop.width, crop.height);
    clearBorderInk(recolourToBlack(pixels.data), crop.width, crop.height);
    // One big glyph on a white margin: the recognizer reads a lone letter best at about 64 px high.
    const scale = Math.max(1, 64 / crop.height), margin = 24;
    const small = createCanvas(crop.width, crop.height);
    small.getContext("2d").putImageData(pixels, 0, 0);
    const big = createCanvas(Math.ceil(crop.width * scale) + 2 * margin, Math.ceil(crop.height * scale) + 2 * margin);
    const context = big.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, big.width, big.height);
    context.drawImage(small, margin, margin, crop.width * scale, crop.height * scale);
    const letter = acceptedLetter((await recognise(big)).join(""));
    if (letter) return letter;
  }
  return null;
}

async function main(input) {
  const write = (message) => process.stdout.write(input.marker + JSON.stringify(message) + "\n");
  const started = performance.now();
  const left = () => input.budgetMs - (performance.now() - started);
  const fs = await import("node:fs");
  const crypto = await import("node:crypto");
  const { createRequire } = await import("node:module");
  const bytes = fs.readFileSync(0);
  const canvasModule = createRequire(import.meta.url)(input.canvasPath);
  const pdfjs = await import(input.pdfUrl);
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: input.packageRoot + "/standard_fonts/",
    cMapUrl: input.packageRoot + "/cmaps/", cMapPacked: true, wasmUrl: input.packageRoot + "/wasm/", iccUrl: input.packageRoot + "/iccs/",
    useWorkerFetch: false, isEvalSupported: false, enableScripting: false, useSystemFonts: false, disableFontFace: true,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    if (input.page < 1 || input.page > pdf.numPages) throw new Error("page " + input.page + " out of 1.." + pdf.numPages);
    const page = await pdf.getPage(input.page);
    const viewport = page.getViewport({ scale: 1 });
    // The operator list of the render itself (a separate getOperatorList builds and decodes it a second time): a render
    // that paints nothing hands it over.
    let list = null;
    const probe = canvasModule.createCanvas(1, 1);
    await page.render({ canvasContext: probe.getContext("2d"), canvas: probe, viewport: page.getViewport({ scale: 0.001 }),
      operationsFilter: (index, operatorList) => { list = operatorList; return false; } }).promise;
    // A page that paints nothing hands no list over: it has no image.
    if (!list) return write({ ok: true, complete: true, images: [] });
    const O = pdfjs.OPS;
    const placements = ocrImagePlacements(list.fnArray, list.argsArray, { save: O.save, restore: O.restore, transform: O.transform,
      paintFormXObjectBegin: O.paintFormXObjectBegin, paintFormXObjectEnd: O.paintFormXObjectEnd,
      paintImageXObject: O.paintImageXObject, paintInlineImageXObject: O.paintInlineImageXObject },
      viewport.transform, { width: viewport.width, height: viewport.height }, input.limits);
    if (!placements.length) return write({ ok: true, complete: true, images: [] });
    const model = (entry) => {
      const data = fs.readFileSync(input.modelRoot + entry[0]);
      const digest = crypto.createHash("sha256").update(data).digest("hex");
      if (data.byteLength !== entry[1] || digest !== entry[2]) throw new Error("model integrity " + entry[0]);
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    };
    const ort = await import(input.ortUrl);
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    const ocv = await import(input.ocvUrl);
    ocv.setPlatform({ createCanvas: (width, height) => canvasModule.createCanvas(width, height),
      loadImage: async () => { throw new Error("no image loading"); }, isCanvas: (value) => value instanceof canvasModule.Canvas });
    const { PaddleOcrService } = await import(input.ocrUrl);
    const service = new PaddleOcrService({
      model: { detection: model(input.models.detection), recognition: model(input.models.recognition),
        charactersDictionary: model(input.models.charactersDictionary) },
      detection: { maxSideLength: input.maxSidePx }, recognition: { strategy: "per-box", recBatchSize: 1 },
      session: { logSeverityLevel: 3, executionProviders: ["wasm"] } });
    await service.initialize();
    const imageOps = new Set(placements.map((placement) => placement.op));
    const images = [];
    let complete = true;
    try {
      for (const placement of placements) {
        if (left() < input.imageMinimumMs) { complete = false; break; }
        const scale = ocrRenderScale(placement, input.dpi, input.maxSidePx);
        const canvas = canvasModule.createCanvas(Math.max(1, Math.ceil((placement.x1 - placement.x0) * scale)),
          Math.max(1, Math.ceil((placement.y1 - placement.y0) * scale)));
        const context = canvas.getContext("2d");
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);
        // Only this image of the page's images is drawn (with the page's strokes and texts over its place).
        await page.render({ canvasContext: context, canvas, viewport: page.getViewport({ scale, offsetX: -placement.x0 * scale,
          offsetY: -placement.y0 * scale }), operationsFilter: (index) => !imageOps.has(index) || index === placement.op }).promise;
        const result = await service.recognize(canvas, { flatten: true, noCache: true });
        const words = (result.results || []).map((entry) => ({ text: String(entry.text).slice(0, 500), confidence: entry.confidence,
          box: { x: entry.box.x, y: entry.box.y, width: entry.box.width, height: entry.box.height } }))
          .filter((entry) => entry.text.trim() && [entry.confidence, entry.box.x, entry.box.y, entry.box.width, entry.box.height].every(Number.isFinite));
        // The schematic's type letter (count-mark-blocks.ts): a failure leaves the image without one, never the words.
        const letter = await schematicLetter(words, canvas, async (crop) => {
          const read = await service.recognize(crop, { flatten: true, noCache: true });
          return (read.results || []).map((entry) => String(entry.text));
        }, (width, height) => canvasModule.createCanvas(width, height)).catch(() => null);
        images.push({ x0: placement.x0, y0: placement.y0, x1: placement.x1, y1: placement.y1, scale, sourceDpi: placement.sourceDpi,
          letter, words });
      }
    } finally {
      await service.destroy();
    }
    write({ ok: true, complete, images });
  } finally {
    await task.destroy().catch(() => {});
  }
}
// Run as a program (node <this file> <input>), never when a test imports its helpers.
if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  const input = JSON.parse(process.argv[2]);
  await main(input).catch((error) => process.stdout.write(input.marker
    + JSON.stringify({ ok: false, error: String((error && error.message) || error).slice(0, 300) }) + "\n"));
}
