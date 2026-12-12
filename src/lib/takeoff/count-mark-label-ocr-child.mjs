// The OCR child processes of the label locator (count-mark-label-ocr-server.ts runs this file with Node, twice per page):
// mode « crop » draws the raster images of one PDF page (the PDF on stdin), mode « read » reads the words in those crops
// (one JSON line each on stdin). Input: a JSON argument; output: marked JSON lines, one per crop or image read, then a
// closing one.
// Plain JavaScript run by Node itself, so that no bundler rewrites it; its helpers are exported for the tests.

/**
 * The images of an operator list worth reading, the sharpest (then the largest) first: each image paint's unit square
 * through the current matrix and the viewport's transform (scale 1, the page's rotation), as the rectangle of it the
 * clip shows, in visible-page points. Images under `minSidePt` on their shorter visible side, page-sized images (a scan)
 * and images under `minSourceDpi` (a coarse raster, a table pasted at 72 dpi: its words read poorly and its text is no
 * fixture's label) are left out.
 *
 * The clip: what the page (its crop box), each clipping path (W, W*, applied with the path that follows it), each form's
 * BBox and each group's bbox leave visible, followed through save/restore and the matrices. A crop draws only its
 * rectangle, so an image is read only where it can be seen. A clip the crop cannot reproduce (a clipping path that is no
 * page-aligned rectangle, a turned form or group box) leaves its images out, as does an image less than
 * `minVisibleShare` of which is visible: what the crop would read there might lie where nothing is seen.
 *
 * The opacity, as the vector extraction follows it: an image is painted at the fill opacity (ExtGState ca), through
 * save/restore and forms; a transparency group that needs isolation is painted whole at its own ca and starts at 1 inside,
 * and a soft mask's group is never painted. An image painted below 1/255 (nothing left once composited on 8 bits) is
 * invisible and left out.
 *
 * @param {ArrayLike<number>} fnArray
 * @param {ArrayLike<unknown>} argsArray
 * @param {Record<"save" | "restore" | "transform" | "paintFormXObjectBegin" | "paintFormXObjectEnd" | "paintImageXObject" | "paintImageXObjectRepeat" | "paintInlineImageXObject" | "clip" | "eoClip" | "constructPath" | "beginGroup" | "endGroup" | "setGState", number>} ops
 * @param {readonly number[]} viewportTransform
 * @param {{ width: number, height: number }} page
 * @param {{ minSidePt: number, maxPageShare: number, minSourceDpi: number, maxImages: number, minVisibleShare: number }} limits
 * @param {(id: unknown) => {width: number, height: number} | null} [decoded]
 * @returns {{complete: boolean, placements: Array<{ op: number, x0: number, y0: number, x1: number, y1: number, pixelWidth: number, pixelHeight: number, sourceDpi: number, matrix: number[], image: unknown }>}}
 */
export function ocrImagePlacements(fnArray, argsArray, ops, viewportTransform, page, limits, decoded = () => null) {
  const multiply = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const EPSILON = 1e-3;
  const intersect = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
  const area = (box) => Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
  const boxOf = (points) => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of points) {
      x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
    }
    return [x0, y0, x1, y1];
  };
  const through = (m, points) => points.map(([x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]);
  // A box of the matrix's own space, in the page: exact when the matrix keeps the box's sides along the page's.
  const boxThrough = (m, b) => ({ box: boxOf(through(m, [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]]])),
    exact: (Math.abs(m[1]) < EPSILON && Math.abs(m[2]) < EPSILON) || (Math.abs(m[0]) < EPSILON && Math.abs(m[3]) < EPSILON) });
  // A clipping path in the page: its bounding box, exact when it is one closed page-aligned rectangle (pdf.js path data:
  // 0 moveTo, 1 lineTo, 2 curveTo, 3 quadraticCurveTo, 4 closePath).
  const pathClip = (m, buffer) => {
    const points = [];
    let rectangle = true, moves = 0;
    for (let j = 0; j < buffer.length;) {
      const op = buffer[j++];
      if (op === 0 || op === 1) {
        if (op === 0) moves += 1;
        points.push([buffer[j++], buffer[j++]]);
      } else if (op === 2 || op === 3) {
        rectangle = false;
        const count = op === 2 ? 3 : 2;
        for (let k = 0; k < count; k += 1) points.push([buffer[j++], buffer[j++]]);
      } else if (op !== 4) return { box: [0, 0, 0, 0], exact: false };
    }
    const shown = through(m, points);
    if (moves !== 1 || (shown.length !== 4 && shown.length !== 5)) rectangle = false;
    for (let k = 0; rectangle && k < shown.length; k += 1) {
      const [ax, ay] = shown[k], [bx, by] = shown[(k + 1) % shown.length];
      if (Math.abs(ax - bx) > EPSILON && Math.abs(ay - by) > EPSILON) rectangle = false;
    }
    return { box: shown.length ? boxOf(shown) : [0, 0, 0, 0], exact: rectangle };
  };
  let state = { ctm: [1, 0, 0, 1, 0, 0], clip: [0, 0, page.width, page.height], exact: true, fillAlpha: 1, clear: false };
  let pendingClip = false;
  const stack = [];
  const narrow = (cut) => {
    state = { ...state, clip: intersect(state.clip, cut.box), exact: state.exact && cut.exact };
  };
  const found = [];
  let complete = true;
  const rank = (left, right) => right.sourceDpi - left.sourceDpi
    || (right.x1 - right.x0) * (right.y1 - right.y0) - (left.x1 - left.x0) * (left.y1 - left.y0);
  const place = (op, image, pixelWidth, pixelHeight, ctm) => {
    if (!state.exact || state.clear || !(state.fillAlpha >= 1 / 255)) return;
    if (!(pixelWidth > 0) || !(pixelHeight > 0) || !ctm.every(Number.isFinite)) {
      complete = false;
      return;
    }
    const m = multiply(viewportTransform, ctm);
    const whole = boxOf(through(m, [[0, 0], [1, 0], [0, 1], [1, 1]]));
    const [x0, y0, x1, y1] = intersect(whole, state.clip);
    const width = x1 - x0, height = y1 - y0;
    if (!(width > 0) || !(height > 0) || area([x0, y0, x1, y1]) < limits.minVisibleShare * area(whole)) return;
    if (!(Math.min(width, height) >= limits.minSidePt) || width * height >= limits.maxPageShare * page.width * page.height) return;
    // The image's own sides on the page (a turned image keeps its pixel rows along its own side).
    const side = (dx, dy) => Math.hypot(dx, dy);
    const sourceDpi = Math.min(pixelWidth / (side(m[0], m[1]) / 72), pixelHeight / (side(m[2], m[3]) / 72));
    if (!(sourceDpi >= limits.minSourceDpi)) return;
    // matrix: the image's unit square to visible-page points; image: its pdf.js object id, or the inline image itself.
    found.push({ op, x0, y0, x1, y1, pixelWidth, pixelHeight, sourceDpi, matrix: m, image });
    // Keep at most the page budget even for long repeat lists. Later, sharper images can displace earlier ones.
    if (found.length > limits.maxImages) {
      complete = false;
      found.sort(rank).pop();
    }
  };
  for (let index = 0; index < fnArray.length; index += 1) {
    const fn = fnArray[index];
    const args = argsArray[index];
    if (fn === ops.save) stack.push(state);
    else if (fn === ops.restore) state = stack.pop() ?? state;
    else if (fn === ops.transform && args) state = { ...state, ctm: multiply(state.ctm, args) };
    else if (fn === ops.paintFormXObjectBegin) {
      stack.push(state);
      const matrix = args?.[0];
      if (matrix && matrix.length === 6) state = { ...state, ctm: multiply(state.ctm, Array.from(matrix)) };
      // The form's BBox, in its own space, clips its content.
      const bbox = args?.[1];
      if (bbox && bbox.length === 4) narrow(boxThrough(multiply(viewportTransform, state.ctm), Array.from(bbox)));
    } else if (fn === ops.paintFormXObjectEnd) state = stack.pop() ?? state;
    else if (fn === ops.beginGroup) {
      stack.push(state);
      const group = args?.[0] ?? {};
      if (group.bbox && group.bbox.length === 4) {
        narrow(boxThrough(multiply(multiply(viewportTransform, state.ctm), group.matrix ?? [1, 0, 0, 1, 0, 0]), Array.from(group.bbox)));
      }
      // A soft mask's group form only masks: it is never painted.
      if (group.smask) state = { ...state, clear: true };
      const simple = (!group.needsIsolation || (!group.isolated && !group.hasSoftMask)) && !group.knockout && !group.isGray
        && state.fillAlpha === 1;
      if (!simple) state = { ...state, clear: state.clear || !(state.fillAlpha > 0), fillAlpha: 1 };
    } else if (fn === ops.endGroup) state = stack.pop() ?? state;
    else if (fn === ops.setGState && Array.isArray(args?.[0])) {
      for (const [key, value] of args[0]) if (key === "ca") state = { ...state, fillAlpha: Number(value) };
    } else if (fn === ops.clip || fn === ops.eoClip) pendingClip = true;
    else if (fn === ops.constructPath) {
      // The clip (W) named before this path applies with it.
      if (pendingClip) {
        const buffer = args?.[1]?.[0];
        narrow(buffer ? pathClip(multiply(viewportTransform, state.ctm), buffer) : { box: [0, 0, 0, 0], exact: true });
      }
      pendingClip = false;
    } else if (fn === ops.paintImageXObjectRepeat) {
      // The optimizer replaces q/cm/Do/Q sequences. The scale and translations are local to the current transform;
      // the original pixel dimensions are only on the decoded object, never in the scale arguments.
      const [image, sx, sy, positions] = args ?? [];
      const pixels = decoded(image);
      if (!pixels || !positions?.length || positions.length % 2 !== 0 || !Number.isFinite(sx) || !Number.isFinite(sy)) {
        complete = false;
        continue;
      }
      for (let i = 0; i < positions.length; i += 2) {
        place(index, image, pixels.width, pixels.height, multiply(state.ctm, [sx, 0, 0, sy, positions[i], positions[i + 1]]));
      }
    } else if ((fn === ops.paintImageXObject || fn === ops.paintInlineImageXObject) && args) {
      const image = args[0];
      const pixelWidth = Number(typeof image === "object" && image ? image.width : args[1]);
      const pixelHeight = Number(typeof image === "object" && image ? image.height : args[2]);
      place(index, image, pixelWidth, pixelHeight, state.ctm);
    }
  }
  return { placements: found.sort(rank), complete };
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
  const kept = String(text).trim();
  // The glyph after « TYPE: » keeps its case until acceptedLetter reads it: a lone « l », « 1 » or « | » is the letter I.
  const carried = /(?:^|\s)TYPE\s*:?\s*([A-Za-z1|!])$/i.exec(kept);
  if (carried) return { letter: acceptedLetter(carried[1]) };
  return /(?:^|\s)TYPE\s*:?$/i.test(kept) ? { letter: null } : null;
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
  const kept = String(text).replace(/[\s:;.,'"`°()[\]{}\\/_-]/g, "");
  // A lone bar read as a lowercase « l », a « 1 » or a « | » is the letter « I ».
  if (/^[l1|!]$/.test(kept)) return "I";
  // Otherwise bars are its circle's traces (« |D| »).
  const upper = kept.replace(/[|!]/g, "").toUpperCase();
  return /^[A-Z]$/.test(upper) ? upper : null;
}

/**
 * The letter of one rendered schematic, from its words: every « TYPE » word's letter, by its own text or by recognising the
 * recoloured area right of it (`recognise` gets a canvas and gives the texts it read). Null when none reads, or when they
 * name different letters.
 * @param {Array<{ text: string, box: { x: number, y: number, width: number, height: number } }>} words
 * @param {{ width: number, height: number, getContext: (kind: "2d") => any }} canvas
 * @param {(crop: any) => Promise<string[]>} recognise
 * @param {(width: number, height: number) => any} createCanvas
 */
export async function schematicLetter(words, canvas, recognise, createCanvas) {
  const letters = new Set();
  for (const word of words) {
    const found = typeWordLetter(word.text);
    if (!found) continue;
    if (found.letter) {
      letters.add(found.letter);
      continue;
    }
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
    if (letter) letters.add(letter);
  }
  // Two « TYPE » words of one image naming different letters: the image is no one block's schematic.
  return letters.size === 1 ? [...letters][0] : null;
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
    // Resolve only the dependencies (including repeat image dimensions). Never paint the page's drawing.
    const O = pdfjs.OPS;
    let list = null;
    const probe = canvasModule.createCanvas(1, 1);
    await page.render({ canvasContext: probe.getContext("2d"), canvas: probe, viewport: page.getViewport({ scale: 0.001 }),
      operationsFilter: (index, operatorList) => { list = operatorList; return operatorList.fnArray[index] === O.dependency; } }).promise;
    if (!list) return write({ kind: "done", complete: true });
    const decoded = (image) => {
      if (typeof image !== "string") return image;
      const objects = image.startsWith("g_") ? page.commonObjs : page.objs;
      return objects.has(image) ? objects.get(image) : null;
    };
    const selection = ocrImagePlacements(list.fnArray, list.argsArray, O, viewport.transform,
      { width: viewport.width, height: viewport.height }, input.limits, decoded);
    const { placements } = selection;
    let complete = selection.complete;
    // How many selected placements still draw each image: one image painted at several places of the page keeps its
    // pixels until its last placement is drawn.
    const remaining = new Map();
    for (const { image } of placements) remaining.set(image, (remaining.get(image) ?? 0) + 1);
    for (const placement of placements) {
      const scale = ocrRenderScale(placement, input.dpi, input.maxSidePx, input.maxPixels);
      const image = decoded(placement.image);
      const rgba = image && imageRgba(image);
      if (!rgba) {
        complete = false;
        continue;
      }
      // Only the image itself is drawn (no other picture, stroke or text of the page), through its own matrix moved to the
      // crop's corner, as pdf.js paints it (its first row at the top of its unit square).
      const source = canvasModule.createCanvas(image.width, image.height);
      source.getContext("2d").putImageData(new canvasModule.ImageData(rgba, image.width, image.height), 0, 0);
      // The crop is the rectangle the clip shows: the canvas's own edges clip the image to it.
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
      // Once its last placement is drawn its pixels are no longer needed (no render follows): they are let go before the
      // next image is drawn.
      const left = (remaining.get(placement.image) ?? 1) - 1;
      remaining.set(placement.image, left);
      if (left <= 0) image.data = null;
      write({ kind: "crop", crop: { x0: placement.x0, y0: placement.y0, x1: placement.x1, y1: placement.y1,
        pixels: placement.pixelWidth * placement.pixelHeight, scale, sourceDpi: placement.sourceDpi,
        png: canvas.toBuffer("image/png").toString("base64") } });
    }
    write({ kind: "done", complete });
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
      write({ kind: "image", image: { x0: crop.x0, y0: crop.y0, x1: crop.x1, y1: crop.y1, pixels: crop.pixels, scale: crop.scale, sourceDpi: crop.sourceDpi,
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
