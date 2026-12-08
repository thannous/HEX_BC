// The OCR child processes of the label locator (count-mark-label-ocr-server.ts runs this file with Node, twice per page):
// mode « crop » draws the raster images of one PDF page (the PDF on stdin), mode « read » reads the words in those crops
// (one JSON line each on stdin). Input: a JSON argument; output: marked JSON lines, one per crop or image read, then a
// closing one.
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
 * @returns {Array<{ op: number, x0: number, y0: number, x1: number, y1: number, pixelWidth: number, pixelHeight: number, sourceDpi: number, matrix: number[], image: unknown }>}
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
      // matrix: the image's unit square to visible-page points; image: its pdf.js object id, or the inline image itself.
      found.push({ op: index, x0, y0, x1, y1, pixelWidth, pixelHeight, sourceDpi, matrix: m, image });
    }
  }
  return found.sort((left, right) => right.sourceDpi - left.sourceDpi
    || (right.x1 - right.x0) * (right.y1 - right.y0) - (left.x1 - left.x0) * (left.y1 - left.y0)).slice(0, limits.maxImages);
}

/**
 * The scale (pixels per point) an image's place is drawn at: `dpi`, lowered so that no side passes `maxSidePx` and the crop
 * holds at most `maxPixels` (the recognizer's memory grows with the pixels it reads).
 * @param {{ x0: number, y0: number, x1: number, y1: number }} placement
 * @param {number} dpi
 * @param {number} maxSidePx
 * @param {number} maxPixels
 */
export function ocrRenderScale(placement, dpi, maxSidePx, maxPixels) {
  const width = Math.max(placement.x1 - placement.x0, 1), height = Math.max(placement.y1 - placement.y0, 1);
  return Math.min(dpi / 72, maxSidePx / Math.max(width, height), Math.sqrt(maxPixels / (width * height)));
}

/**
 * A decoded pdf.js image (kind 1: 1 bit per pixel, rows padded to a byte, 1 is white; 2: RGB; 3: RGBA) as RGBA pixels.
 * @param {{ width: number, height: number, kind: number, data: Uint8Array | Uint8ClampedArray }} image
 * @returns {Uint8ClampedArray | null}
 */
export function imageRgba(image) {
  const { width, height, kind, data } = image;
  const pixels = width * height;
  if (!(width > 0) || !(height > 0) || !data) return null;
  if (kind === 3 && data.length >= pixels * 4) return new Uint8ClampedArray(data.buffer, data.byteOffset, pixels * 4);
  const rgba = new Uint8ClampedArray(pixels * 4);
  if (kind === 2 && data.length >= pixels * 3) {
    for (let pixel = 0, from = 0, to = 0; pixel < pixels; pixel += 1, from += 3, to += 4) {
      rgba[to] = data[from];
      rgba[to + 1] = data[from + 1];
      rgba[to + 2] = data[from + 2];
      rgba[to + 3] = 255;
    }
    return rgba;
  }
  const row = (width + 7) >> 3;
  if (kind === 1 && data.length >= row * height) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const value = (data[y * row + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
        const to = (y * width + x) * 4;
        rgba[to] = rgba[to + 1] = rgba[to + 2] = value;
        rgba[to + 3] = 255;
      }
    }
    return rgba;
  }
  return null;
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
 * The letter « I » when the recognizer sees nothing: its detector finds no text in a lone thin bar. The ink left (after
 * recolourToBlack and clearBorderInk) is then one upright bar, at least three times as high as wide, filling most of its
 * box, a fifth of the crop's height (2 word heights) and 8 px at least (measured: an « I » of 18 px in a 75 px crop). Null otherwise (no ink, or any other shape).
 * @param {Uint8ClampedArray | Uint8Array} data RGBA, black ink on white
 * @param {number} width
 * @param {number} height
 */
export function loneBarLetter(data, width, height) {
  let x0 = width, y0 = height, x1 = -1, y1 = -1, ink = 0;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    if (data[(y * width + x) * 4] !== 0) continue;
    ink += 1;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  if (!ink) return null;
  const boxWidth = x1 - x0 + 1, boxHeight = y1 - y0 + 1;
  return boxHeight >= 3 * boxWidth && boxHeight >= Math.max(8, height / 5) && ink >= 0.6 * boxWidth * boxHeight ? "I" : null;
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
    const letter = acceptedLetter((await recognise(big)).join("")) ?? loneBarLetter(pixels.data, crop.width, crop.height);
    if (letter) return letter;
  }
  return null;
}

/**
 * First program: the crops of a page's images, drawn from their decoded pixels, as PNG. pdf.js decodes every image of the
 * page with its operator list, so this runs apart from the recognizer, whose memory would add to it.
 */
async function cropMain(input, write) {
  const fs = await import("node:fs");
  const { createRequire } = await import("node:module");
  const bytes = fs.readFileSync(0);
  const canvasModule = createRequire(import.meta.url)(input.canvasPath);
  const pdfjs = await import(input.pdfUrl);
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes), standardFontDataUrl: input.packageRoot + "/standard_fonts/",
    cMapUrl: input.packageRoot + "/cmaps/", cMapPacked: true, wasmUrl: input.packageRoot + "/wasm/", iccUrl: input.packageRoot + "/iccs/",
    useWorkerFetch: false, isEvalSupported: false, enableScripting: false, useSystemFonts: false, disableFontFace: true,
    isOffscreenCanvasSupported: false, isImageDecoderSupported: false, verbosity: 0,
    // An image of more pixels is not decoded at all (pdf.js leaves it out): it bounds what one picture may cost.
    maxImageSize: input.maxImagePixels });
  try {
    const pdf = await task.promise;
    if (input.page < 1 || input.page > pdf.numPages) throw new Error("page " + input.page + " out of 1.." + pdf.numPages);
    const page = await pdf.getPage(input.page);
    const viewport = page.getViewport({ scale: 1 });
    // The operator list of a render that paints nothing (no page operator runs: a dense drawing would cost far more than
    // its pictures).
    let list = null;
    const probe = canvasModule.createCanvas(1, 1);
    await page.render({ canvasContext: probe.getContext("2d"), canvas: probe, viewport: page.getViewport({ scale: 0.001 }),
      operationsFilter: (index, operatorList) => { list = operatorList; return false; } }).promise;
    // A page that paints nothing hands no list over: it has no image.
    if (!list) return write({ kind: "done", complete: true });
    const O = pdfjs.OPS;
    const placements = ocrImagePlacements(list.fnArray, list.argsArray, { save: O.save, restore: O.restore, transform: O.transform,
      paintFormXObjectBegin: O.paintFormXObjectBegin, paintFormXObjectEnd: O.paintFormXObjectEnd,
      paintImageXObject: O.paintImageXObject, paintInlineImageXObject: O.paintInlineImageXObject },
      viewport.transform, { width: viewport.width, height: viewport.height }, input.limits);
    // An image's decoded pixels, as pdf.js sent them with the operator list (an id of the page, or of the document when it
    // starts with « g_ »); an inline image carries its own.
    const decoded = (image) => typeof image === "string"
      ? new Promise((resolve) => (image.startsWith("g_") ? page.commonObjs : page.objs).get(image, resolve))
      : Promise.resolve(image);
    for (const placement of placements) {
      const scale = ocrRenderScale(placement, input.dpi, input.maxSidePx, input.maxPixels);
      const image = await decoded(placement.image);
      const rgba = image && imageRgba(image);
      if (!rgba) continue;
      // Only the image itself is drawn (no other picture, stroke or text of the page), through its own matrix moved to the
      // crop's corner, as pdf.js paints it (its first row at the top of its unit square).
      const source = canvasModule.createCanvas(image.width, image.height);
      source.getContext("2d").putImageData(new canvasModule.ImageData(rgba, image.width, image.height), 0, 0);
      const canvas = canvasModule.createCanvas(Math.max(1, Math.ceil((placement.x1 - placement.x0) * scale)),
        Math.max(1, Math.ceil((placement.y1 - placement.y0) * scale)));
      const context = canvas.getContext("2d");
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      const m = placement.matrix;
      context.setTransform(scale * m[0], scale * m[1], scale * m[2], scale * m[3], scale * (m[4] - placement.x0),
        scale * (m[5] - placement.y0));
      context.scale(1 / image.width, -1 / image.height);
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.drawImage(source, 0, -image.height, image.width, image.height);
      // Its pixels are no longer needed (no render follows): they are let go before the next image is drawn.
      image.data = null;
      write({ kind: "crop", crop: { x0: placement.x0, y0: placement.y0, x1: placement.x1, y1: placement.y1, scale, sourceDpi: placement.sourceDpi,
        png: canvas.toBuffer("image/png").toString("base64") } });
    }
    write({ kind: "done", complete: true });
  } finally {
    await task.destroy().catch(() => {});
  }
}

/** Second program: the words of each crop (one JSON line each on stdin), one line per crop as it is read. */
async function readMain(input, write) {
  const started = performance.now();
  const left = () => input.budgetMs - (performance.now() - started);
  const fs = await import("node:fs");
  const crypto = await import("node:crypto");
  const { createRequire } = await import("node:module");
  const crops = fs.readFileSync(0, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  if (!crops.length) return write({ kind: "done", complete: true });
  const canvasModule = createRequire(import.meta.url)(input.canvasPath);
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
  let complete = true;
  try {
    for (const crop of crops) {
      if (left() < input.imageMinimumMs) { complete = false; break; }
      const picture = await canvasModule.loadImage(Buffer.from(crop.png, "base64"));
      const canvas = canvasModule.createCanvas(picture.width, picture.height);
      canvas.getContext("2d").drawImage(picture, 0, 0);
      const result = await service.recognize(canvas, { flatten: true, noCache: true });
      const words = (result.results || []).map((entry) => ({ text: String(entry.text).slice(0, 500), confidence: entry.confidence,
        box: { x: entry.box.x, y: entry.box.y, width: entry.box.width, height: entry.box.height } }))
        .filter((entry) => entry.text.trim() && [entry.confidence, entry.box.x, entry.box.y, entry.box.width, entry.box.height].every(Number.isFinite));
      // The schematic's type letter (count-mark-blocks.ts), read in this crop: a failure leaves the image without one.
      const letter = await schematicLetter(words, canvas, async (small) => {
        const read = await service.recognize(small, { flatten: true, noCache: true });
        return (read.results || []).map((entry) => String(entry.text));
      }, (width, height) => canvasModule.createCanvas(width, height)).catch(() => null);
      write({ kind: "image", image: { x0: crop.x0, y0: crop.y0, x1: crop.x1, y1: crop.y1, scale: crop.scale, sourceDpi: crop.sourceDpi,
        letter, words } });
    }
  } finally {
    await service.destroy();
  }
  write({ kind: "done", complete });
}

// Run as a program (node <this file> <input>), never when a test imports its helpers.
if (process.argv[1] && import.meta.url === (await import("node:url")).pathToFileURL(process.argv[1]).href) {
  const input = JSON.parse(process.argv[2]);
  // Marked JSON lines on stdout, written as they come: a program killed at its deadline or for its memory leaves to its
  // parent what it finished.
  const write = (message) => process.stdout.write(input.marker + JSON.stringify(message) + "\n");
  await (input.mode === "read" ? readMain(input, write) : cropMain(input, write))
    .catch((error) => write({ kind: "error", error: String((error && error.message) || error).slice(0, 300) }));
}
