// The page of the plan viewer's bench (run-takeoff-plan-viewer-bench.ts bundles it with esbuild): it draws a heavy
// fictional plan as the detail of a poste does, with the app's own geometry and detail tile (pdf-page-geometry.ts,
// pdf-visible-detail.ts), and with the viewer's way before December 2026 for comparison where it changed (c205cf10b): the
// sharp zoom drawn off-screen and copied, the tile of the visible patch alone, run over every operation of the page, and no
// bounds of the page's operations recorded.
import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFPageProxy } from "pdfjs-dist";

import { pdfDetailCovers, preparePdfDetail, type PdfDetail } from "@/components/takeoff/review/pdf-visible-detail";
import { PDF_MAX_DEVICE_PIXEL_RATIO, pdfCanvasPixels, pdfCanvasScale } from "@/lib/takeoff/pdf-page-geometry";

const FRAME = { width: 1100, height: 800 };
const PREVIEW_PIXELS = 2 * 1024 * 1024;
const DETAIL_PIXELS = 4 * 1024 * 1024;

type Measured = { ms: number; worstGapMs: number; longestTaskMs: number };
type State = { task: PDFDocumentLoadingTask; page: PDFPageProxy; size: { width: number; height: number }; front: HTMLCanvasElement;
  back: HTMLCanvasElement; tile: HTMLCanvasElement | null; shownTile: { scale: number; area: PdfDetail["area"] } | null; zoom: number };
let state: State | null = null;

const frames = (count = 1) => new Promise<void>((resolve) => {
  let left = count;
  const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
  requestAnimationFrame(step);
});

/**
 * Times `work` with the worst gap between two animation frames and the longest task meanwhile; with `gapsSince` in its
 * result (a time of performance.now()), the worst gap after that time too.
 */
async function measure<T extends object>(work: () => Promise<T & { gapsSince?: number }>): Promise<Measured & T & { worstGapSinceMs?: number }> {
  await frames(2);
  const gaps: number[] = [];
  const ends: number[] = [];
  const tasks: number[] = [];
  const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) tasks.push(entry.duration); });
  observer.observe({ type: "longtask" });
  let last: number | null = null;
  let running = true;
  const tick = (now: number) => {
    if (last !== null) {
      gaps.push(now - last);
      ends.push(now);
    }
    last = now;
    if (running) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  await frames(2);
  const started = performance.now();
  const result = await work();
  const ms = performance.now() - started;
  await frames(3);
  running = false;
  for (const entry of observer.takeRecords()) tasks.push(entry.duration);
  observer.disconnect();
  const since = result.gapsSince;
  const worstGapSinceMs = since === undefined ? undefined : Math.round(Math.max(0, ...gaps.filter((_, index) => ends[index]! > since)));
  return { ms: Math.round(ms), worstGapMs: Math.round(Math.max(0, ...gaps)), longestTaskMs: Math.round(Math.max(0, ...tasks)), ...result,
    ...(worstGapSinceMs === undefined ? {} : { worstGapSinceMs }) };
}

const sheet = () => document.getElementById("sheet")!;
function canvas(id: string) {
  document.getElementById(id)?.remove();
  const element = document.createElement("canvas");
  element.id = id;
  sheet().append(element);
  return element;
}
function release(element: HTMLCanvasElement | null) {
  if (!element) return;
  element.width = 0;
  element.height = 0;
}

/** The view of the detail of a poste at a zoom of the fitted page, centred, panned by `pan`. */
function view(zoom: number, pan = { x: 0, y: 0 }) {
  const { size } = state!;
  const fit = Math.min(FRAME.width / size.width, FRAME.height / size.height);
  const scale = fit * zoom;
  return { scale, offset: { x: (FRAME.width - size.width * scale) / 2 + pan.x, y: (FRAME.height - size.height * scale) / 2 + pan.y } };
}

/** The view of a zoom of the fitted page with its point `at` (in fractions of the page) in the frame's middle: a bring. */
function broughtView(zoom: number, at: { x: number; y: number }) {
  const { size } = state!;
  const scale = Math.min(FRAME.width / size.width, FRAME.height / size.height) * zoom;
  return { scale, offset: { x: FRAME.width / 2 - at.x * size.width * scale, y: FRAME.height / 2 - at.y * size.height * scale } };
}

/** The base canvas and its spare laid at a screen scale. */
function laySheet(scale: number) {
  const { front, back, size } = state!;
  for (const surface of [front, back]) {
    surface.style.width = `${size.width * scale}px`;
    surface.style.height = `${size.height * scale}px`;
  }
}

/** The base canvas's pixels at a zoom (usePdfPage), with whether that canvas is past its ceiling there. */
function basePixels(zoom: number) {
  const { page, size } = state!;
  const { scale } = view(zoom);
  const dpr = Math.min(window.devicePixelRatio || 1, PDF_MAX_DEVICE_PIXEL_RATIO);
  const backing = pdfCanvasScale(size, scale, dpr);
  let viewport = page.getViewport({ scale: backing });
  const pixels = pdfCanvasPixels(viewport.width, viewport.height);
  if (pixels.ratio < 1) viewport = page.getViewport({ scale: backing * pixels.ratio });
  return { scale, viewport, pixels, capped: backing < scale * dpr };
}

const MIB = 1024 * 1024;
const bytes = (...canvases: Array<HTMLCanvasElement | null>) => canvases.reduce((sum, item) => sum + (item ? item.width * item.height * 4 : 0), 0);

/** pdf-visible-detail.ts before December 2026: the visible patch alone, its bounds unused. */
function formerDetail({ scale, offset }: { scale: number; offset: { x: number; y: number } }) {
  const { page, front } = state!;
  const dpr = Math.min(window.devicePixelRatio || 1, PDF_MAX_DEVICE_PIXEL_RATIO);
  if (!front.width || pdfCanvasScale(state!.size, scale, dpr) >= scale * dpr) return null;
  const viewport = page.getViewport({ scale });
  const left = Math.max(0, -offset.x), top = Math.max(0, -offset.y);
  const width = Math.min(viewport.width, FRAME.width - offset.x) - left;
  const height = Math.min(viewport.height, FRAME.height - offset.y) - top;
  if (!(width > 0 && height > 0)) return null;
  const ratio = Math.min(dpr, Math.sqrt(DETAIL_PIXELS / (width * height)));
  const pixelsX = Math.min(DETAIL_PIXELS, Math.max(1, Math.floor(width * ratio)));
  const pixelsY = Math.min(Math.floor(DETAIL_PIXELS / pixelsX), Math.max(1, Math.floor(height * ratio)));
  const xScale = pixelsX / width, yScale = pixelsY / height;
  return { render(target: HTMLCanvasElement) {
    target.width = pixelsX;
    target.height = pixelsY;
    Object.assign(target.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
    return page.render({ canvas: target, viewport, transform: [xScale, 0, 0, yScale, -left * xScale, -top * yScale] });
  } };
}

/**
 * The tile's pixels: the SHA-256 of their RGBA bytes with the tile's size (two ways of drawing it agree only on the same
 * bytes), a count of dark pixels and their sharpness (the mean step between two neighbours of a row, which a halved
 * image lowers).
 */
async function tilePixels() {
  const tile = state?.tile;
  if (!tile?.width) return null;
  const data = tile.getContext("2d")!.getImageData(0, 0, tile.width, tile.height).data;
  let ink = 0, steps = 0;
  for (let index = 0; index < data.length; index += 4) {
    const value = data[index]! + data[index + 1]! + data[index + 2]!;
    if (value < 600) ink++;
    if ((index / 4) % tile.width) steps += Math.abs(value - data[index - 4]! - data[index - 3]! - data[index - 2]!);
  }
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { size: `${tile.width}×${tile.height}`, sha256: digest, ink, sharpness: Math.round((steps / (tile.width * tile.height)) * 100) / 100 };
}

const bench = {
  ready: true,
  info: () => ({ userAgent: navigator.userAgent, devicePixelRatio, frame: FRAME }),

  /** Opens a plan with the options of plan-pdf-client.ts (`canvasMaxAreaInBytes` added for its own question). */
  async open(name: string, canvasMaxAreaInBytes?: number) {
    GlobalWorkerOptions.workerSrc = "/pdfjs/build/pdf.worker.min.mjs";
    const root = new URL("/assets/pdfjs/", location.origin).href;
    const task = getDocument({ url: `/pdfs/${name}`, useSystemFonts: true, cMapUrl: root + "cmaps/", cMapPacked: true,
      standardFontDataUrl: root + "standard_fonts/", wasmUrl: root + "wasm/", iccUrl: root + "iccs/",
      ...(canvasMaxAreaInBytes ? { canvasMaxAreaInBytes } : {}) });
    const document = await task.promise;
    const page = await document.getPage(1);
    const unit = page.getViewport({ scale: 1 });
    state = { task, page, size: { width: unit.width, height: unit.height }, front: canvas("base"), back: canvas("spare"),
      tile: null, shownTile: null, zoom: 1 };
    state.back.hidden = true;
    return { size: state.size };
  },

  /**
   * The page drawn at the fitted view, as a poste opens it. `now`: recording the bounds of its operations once it is past
   * its ceiling; `recorded`: recording them whatever its size (what a tile at any zoom then filters by).
   */
  firstPaint: (way: "before" | "now" | "recorded") => measure(async () => {
    const { page, size, front } = state!;
    const { scale, viewport, pixels, capped } = basePixels(1);
    front.style.width = `${size.width * scale}px`;
    front.style.height = `${size.height * scale}px`;
    front.width = pixels.width;
    front.height = pixels.height;
    await page.render({ canvas: front, viewport, recordOperations: way === "recorded" || (way === "now" && capped) }).promise;
    return { canvas: `${pixels.width}×${pixels.height}` };
  }),

  /**
   * The sharp page of a zoom. `copy` (before): drawn on a canvas made for it, then copied onto the one shown. `swap`
   * (now): drawn on the spare canvas, which is shown in its place; the other is emptied. Only `swap` records the page's
   * bounds, as the viewer does now.
   */
  zoom: (zoom: number, way: "copy" | "swap") => measure(async () => {
    const current = state!;
    const { page, size } = current;
    const { scale, viewport, pixels } = basePixels(zoom);
    for (const surface of [current.front, current.back]) {
      surface.style.width = `${size.width * scale}px`;
      surface.style.height = `${size.height * scale}px`;
    }
    current.zoom = zoom;
    if (current.front.width === pixels.width && current.front.height === pixels.height) return { drawn: false, peakMiB: 0, copyMs: 0 };
    const target = way === "swap" ? current.back : document.createElement("canvas");
    target.width = pixels.width;
    target.height = pixels.height;
    let peak = bytes(current.front, target);
    await page.render({ canvas: target, viewport, recordOperations: way === "swap" }).promise;
    let copyMs = 0;
    if (way === "swap") {
      target.hidden = false;
      current.front.hidden = true;
      release(current.front);
      [current.front, current.back] = [target, current.front];
    } else {
      const started = performance.now();
      current.front.width = target.width;
      current.front.height = target.height;
      // The copy reads the canvas drawn while both are allocated.
      peak = Math.max(peak, bytes(current.front, target));
      current.front.getContext("2d")!.drawImage(target, 0, 0);
      copyMs = Math.round(performance.now() - started);
      release(target);
    }
    return { drawn: true, canvas: `${pixels.width}×${pixels.height}`, peakMiB: Math.round(peak / MIB), copyMs };
  }),

  /**
   * The sharp tile of what the frame shows, at the zoom drawn last and panned by `pan`. `before`: the visible
   * patch, every operation run. `now`: preparePdfDetail with its margin and the recorded bounds; nothing drawn
   * when the tile shown still covers the view. `unfiltered`: that tile, every operation run (the same pixels expected).
   * `zoom`: the tile at that zoom before its sharp page, as the viewer draws it once the page's bounds are known.
   */
  tile: (way: "before" | "now" | "unfiltered", pan = { x: 0, y: 0 }, zoom?: number) => measure(async () => {
    const current = state!;
    if (zoom) current.zoom = zoom;
    const { scale, offset } = view(current.zoom, pan);
    if (way !== "before") {
      const detail = preparePdfDetail(current.page, scale, FRAME, offset);
      if (!detail) return { drawn: false, filtered: false };
      if (way === "now" && current.shownTile && pdfDetailCovers(current.shownTile, detail)) return { drawn: false, filtered: false };
      current.tile = canvas("tile");
      const bounds = current.page.recordedBBoxes;
      if (way === "unfiltered") current.page.recordedBBoxes = null;
      try {
        await detail.render(current.tile).promise;
      } finally {
        current.page.recordedBBoxes = bounds;
      }
      current.shownTile = { scale: detail.scale, area: detail.area };
      return { drawn: true, filtered: way === "now" && bounds !== null, canvas: `${current.tile.width}×${current.tile.height}` };
    }
    const detail = formerDetail(view(current.zoom, pan));
    if (!detail) return { drawn: false, filtered: false };
    current.tile = canvas("tile");
    await detail.render(current.tile).promise;
    current.shownTile = null;
    return { drawn: true, filtered: false, canvas: `${current.tile.width}×${current.tile.height}` };
  }),

  tilePixels,

  /**
   * A poste opened, then brought to `at` at `zoom` as soon as its first paint completes, as each viewer schedules it (the
   * sharp page 160 ms after the view changed, the tile 150 ms then 100 ms after its turn came). `before` (c205cf10b): no
   * bounds, the sharp page drawn off-screen and copied, then the visible patch's tile, every operation run. `zoom`: the
   * bounds recorded by the sharp page, the tile after it. `first`: the bounds recorded by the first paint, the tile
   * without waiting for the sharp page. Times from the bring, and the worst gap between two frames after it.
   */
  openThenBring: (way: "before" | "zoom" | "first", zoom = 4, at = { x: 0.6, y: 0.45 }) => measure(async () => {
    const current = state!;
    const { page } = current;
    const opened = performance.now();
    const fitted = basePixels(1);
    laySheet(fitted.scale);
    current.front.width = fitted.pixels.width;
    current.front.height = fitted.pixels.height;
    await page.render({ canvas: current.front, viewport: fitted.viewport,
      recordOperations: way === "first" || (way === "zoom" && fitted.capped) }).promise;
    const firstPaintMs = performance.now() - opened;

    const brought = performance.now();
    const shown = broughtView(zoom, at);
    laySheet(shown.scale);
    const { viewport, pixels } = basePixels(zoom);
    const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    const drawSharp = async () => {
      const target = way === "before" ? document.createElement("canvas") : current.back;
      target.width = pixels.width;
      target.height = pixels.height;
      await page.render({ canvas: target, viewport, recordOperations: way === "zoom" }).promise;
      if (way === "before") {
        current.front.width = target.width;
        current.front.height = target.height;
        current.front.getContext("2d")!.drawImage(target, 0, 0);
        release(target);
      } else {
        target.hidden = false;
        current.front.hidden = true;
        release(current.front);
        [current.front, current.back] = [target, current.front];
      }
      return performance.now() - brought;
    };
    let filtered = false;
    const drawTile = async () => {
      current.tile = canvas("tile");
      filtered = way !== "before" && page.recordedBBoxes !== null;
      const detail = way === "before" ? formerDetail(shown) : preparePdfDetail(page, shown.scale, FRAME, shown.offset);
      if (!detail) throw new Error("Aucune tuile à ce zoom.");
      await detail.render(current.tile).promise;
      return performance.now() - brought;
    };
    let sharpMs: number, tileMs: number;
    if (way === "first") [tileMs, sharpMs] = await Promise.all([later(100).then(drawTile), later(160).then(drawSharp)]);
    else {
      sharpMs = await later(160).then(drawSharp);
      tileMs = await later(way === "before" ? 150 : 100).then(drawTile);
    }
    return { firstPaintMs: Math.round(firstPaintMs), tileMs: Math.round(tileMs), sharpMs: Math.round(sharpMs), filtered, gapsSince: brought };
  }),

  /**
   * A bring that comes `cancelAfterMs` into the first paint, which records the bounds: the first paint stopped, what pdf.js
   * kept of its bounds forgotten (usePdfPage), the brought view's sharp page drawn at once, recording them again. Then the
   * tile, filtered by them, against every operation run, at `zoom` and four times more; and, had the partial bounds stayed,
   * whether the tile would have kept its pixels.
   */
  async bringDuringFirstPaint(cancelAfterMs: number, zoom = 4, at = { x: 0.6, y: 0.45 }) {
    const current = state!;
    const { page } = current;
    const fitted = basePixels(1);
    laySheet(fitted.scale);
    current.front.width = fitted.pixels.width;
    current.front.height = fitted.pixels.height;
    const first = page.render({ canvas: current.front, viewport: fitted.viewport, recordOperations: true });
    let firstCompleted = false;
    const settled = first.promise.then(() => { firstCompleted = true; }, () => undefined);
    await new Promise((resolve) => setTimeout(resolve, cancelAfterMs));
    first.cancel();
    await settled;
    const left = page.recordedBBoxes;
    page.recordedBBoxes = null;
    laySheet(broughtView(zoom, at).scale);
    const { viewport, pixels } = basePixels(zoom);
    current.back.width = pixels.width;
    current.back.height = pixels.height;
    await page.render({ canvas: current.back, viewport, recordOperations: true }).promise;
    const recorded = page.recordedBBoxes;
    const tileSha = async (scale: number, offset: { x: number; y: number }, bounds: unknown) => {
      page.recordedBBoxes = bounds as typeof recorded;
      try {
        current.tile = canvas("tile");
        await preparePdfDetail(page, scale, FRAME, offset)!.render(current.tile).promise;
        return (await tilePixels())!.sha256;
      } finally {
        page.recordedBBoxes = recorded;
      }
    };
    const compared: Record<string, { same: boolean; sha256: string }> = {};
    for (const at4 of [zoom, zoom * 4]) {
      const { scale, offset } = broughtView(at4, at);
      const sha256 = await tileSha(scale, offset, recorded);
      compared[`zoom${at4}`] = { same: sha256 === await tileSha(scale, offset, null), sha256 };
    }
    const { scale, offset } = broughtView(zoom, at);
    const partialSame = left ? (await tileSha(scale, offset, left)) === compared[`zoom${zoom}`]!.sha256 : null;
    return { firstCompleted, partialLeft: left !== null, partialSame, recorded: recorded !== null, ...compared };
  },

  /**
   * A neighbour drawn ahead (pdf-page-previews.ts, 2 MP at most) for a page turn at `zoom`; the plan's page stands in.
   * `record`: recording the bounds of its operations (those of this page let go first). Fitted, a preview has the pixels of
   * the page on a screen at 1 ×, which usePdfPage shows as its page and then draws again hidden to record them.
   */
  preview: (zoom: number, record = false) => measure(async () => {
    const { page, size } = state!;
    const scale = Math.min(pdfCanvasScale(size, view(zoom).scale, 1), Math.sqrt(PREVIEW_PIXELS / (size.width * size.height)));
    const viewport = page.getViewport({ scale });
    const pixels = pdfCanvasPixels(viewport.width, viewport.height);
    const target = document.createElement("canvas");
    target.width = pixels.width;
    target.height = pixels.height;
    if (record) page.recordedBBoxes = null;
    await page.render({ canvas: target, viewport, recordOperations: record }).promise;
    release(target);
    return { canvas: `${pixels.width}×${pixels.height}`, recorded: page.recordedBBoxes !== null };
  }),

  async close() {
    if (!state) return;
    for (const element of sheet().querySelectorAll("canvas")) release(element);
    sheet().replaceChildren();
    await state.task.destroy();
    state = null;
  },
};

declare global {
  interface Window { planViewerBench: typeof bench }
}
window.planViewerBench = bench;
