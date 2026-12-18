"use client";

import { useCallback, useEffect, useMemo, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";

import {
  normalizePdfRotation,
  pdfBaseCanvasPixels,
  pdfCanvasPixels,
  pdfCanvasScale,
  PDF_MAX_DEVICE_PIXEL_RATIO,
  PDF_MAX_CANVAS_PIXELS,
  type PdfPageFailure,
  type PdfPageRotation,
  type PdfPageSize,
} from "@/lib/takeoff/pdf-page-geometry";

import { PdfDetailTiles } from "./pdf-detail-tiles";
import { PdfPagePreviews, type PdfPreviewScale } from "./pdf-page-previews";
import { pdfDetailCovers, preparePdfDetail, recordedOperationBounds, type PdfDetail } from "./pdf-visible-detail";
import { openPlanPage, type createPlanPdfPair, type PlanPdfLocation } from "@/lib/takeoff/plan-pdf-client";

export type { PdfPageFailure } from "@/lib/takeoff/pdf-page-geometry";

/**
 * The page reader of the review (lot 5, extracted from the vector viewer): one PDF loaded at a time, one page of it
 * drawn on a canvas at the screen's scale, whether or not an analysis read vectors on it (a scanned plan, a reading with
 * no vector page). The caller says which bytes to show (`source`), which original page (1-based) and at which scale; it
 * draws its own marks over the canvas from the page's size at scale 1 (the visible page, rotation applied).
 *
 * - A new source clears the canvas at once, stops the previous load and the render in progress, and is never drawn under
 *   another source's page: a document answers only for the key it was loaded for. No source (a screen between two of its
 *   requests) shows nothing and keeps the document loaded last, or still loading: the same key given again is drawn from
 *   it, not loaded again.
 * - The canvas is drawn under the pixel ceiling (pdf-page-geometry.ts, lower on a touch device) and stretched beyond;
 *   past it, the part of the page the frame shows is drawn sharp on a tile laid over it (pdf-visible-detail.ts).
 * - A zoom keeps the page drawn until the sharper one is complete: drawn on the spare canvas when the caller lays one
 *   (the two then swap, and the one hidden is emptied), else off-screen and copied.
 * - The URL is asked once per source, when its document is loaded (a private URL with a short life, validated by the
 *   server at that request); nothing is fetched while no source is given.
 */

export type PdfPageSource = {
  /** The identity of the bytes: two sources with one key are the same document. */
  key: string;
  /** Use the PDF glyph shapes for pixel comparisons, including pages rendered ahead. */
  renderText?: "screen" | "outlines";
  /** The address of the bytes, asked when the document is loaded; null when there is none to show. */
  url: () => Promise<PlanPdfLocation | null>;
  pair?: ReturnType<typeof createPlanPdfPair>;
};

/** What pdf.js reads of the page shown: its view box (CropBox), its own rotation and its UserUnit. */
export type PdfPageGeometry = { viewBox: readonly [number, number, number, number]; rotation: PdfPageRotation; userUnit: number };

export type PdfPageState = {
  pdfPage?:PDFPageProxy|null;
  pdfDocument?: PDFDocumentProxy | null;
  /** A text read may finish after the viewer has moved on. Release the loan in finally. */
  borrowText?: (pdfKey: string) => Promise<{ task: PDFDocumentLoadingTask; release: () => void } | null>;
  /** The page shown, at scale 1, once read from the document loaded for the current source. */
  size: PdfPageSize | null;
  /** The same page's geometry, for a caller that records points on it. */
  geometry: PdfPageGeometry | null;
  pageCount: number | null;
  /** The document or the page is being read. */
  loading: boolean;
  rendering: boolean;
  /** The current page and scale have completed their render to the canvas. */
  painted: boolean;
  /** A sharper tile can still be queued over an already painted page after a pan. */
  pendingDetail?: () => Promise<boolean> | undefined;
  failure: PdfPageFailure | null;
  /** A failure attributed to the current document and page, including on the first render of a new request. */
  currentFailure: PdfPageFailure | null;
  /** SHA-256 of the current document, read on demand for a decision tied to its exact revision. */
  contentHash?: () => Promise<string>;
  /** The current document's optional-content configuration (the layers shown), read on demand. */
  optionalContent?: () => ReturnType<PDFDocumentProxy["getOptionalContentConfig"]>;
  /** The canvas the page is drawn on now (`canvas`, or the spare once they swapped), the same object from one render to the next. */
  drawnCanvas: { readonly current: HTMLCanvasElement | null };
  /**
   * While held (the member moves the plan), the neighbouring pages are not drawn ahead: the gesture keeps the main thread.
   * The same function from one render to the next.
   */
  holdBackground: (held: boolean) => void;
};

type LoadedDocument = { key: string; document: PDFDocumentProxy; previews: PdfPagePreviews };
type LoadedPage = { key: string; number: number; page: PDFPageProxy; size: PdfPageSize; geometry: PdfPageGeometry | null };
type PageTask = Awaited<ReturnType<typeof openPlanPage>>;
type KeptDocument = { key: string; task: PageTask; loaded: LoadedDocument; users: number };
/** A document being loaded for a key: what asked it may leave and come back (no source between two requests). */
type Opening = { cancelled: Promise<void>; cancel: () => void; key: string; task: PageTask | null; abandoned: boolean; done: Promise<LoadedDocument | null> };
/** The frame and the canvases the reader worked with after the last render, as the page had them. */
type Bound = { frame: HTMLElement | null; observer: ResizeObserver | null; tile: HTMLCanvasElement | null;
  spareTile: HTMLCanvasElement | null; canvas: HTMLCanvasElement | null; spare: HTMLCanvasElement | null };
const UNBOUND: Bound = { frame: null, observer: null, tile: null, spareTile: null, canvas: null, spare: null };
/** A tile being drawn, which a later view may let finish when it still covers what that view shows. */
type TileJob = { page: PDFPageProxy; detail: PdfDetail; ready: Promise<boolean>; cancel: () => void };

/** A zoom waits this long before the sharper page is drawn: a second step of the zoom replaces it. */
const SHARPEN_DELAY_MS = 160;
/** A tile waits this long after the view settles: the next press of a zoom button replaces it. */
const TILE_DELAY_MS = 100;

function dropUser(entry: KeptDocument) {
  if (--entry.users === 0) void entry.task.destroy().catch(() => undefined);
}

function release(entry: KeptDocument) {
  entry.loaded.previews.dispose();
  dropUser(entry);
}

/** Lets the loading task of `opening` go, once: its worker and what it read are freed. */
function stopTask(opening: Opening) {
  const task = opening.task;
  opening.task = null;
  void task?.destroy().catch(() => undefined);
}

function abandon(opening: Opening) {
  opening.abandoned = true;
  opening.cancel();
  stopTask(opening);
}

/** The page's geometry when pdf.js gives one that is whole (four finite numbers of a view box, a positive UserUnit). */
function geometryOf(proxy: PDFPageProxy): PdfPageGeometry | null {
  const view = Array.isArray(proxy.view) ? proxy.view : [];
  const userUnit = typeof proxy.userUnit === "number" && proxy.userUnit > 0 ? proxy.userUnit : 1;
  if (view.length !== 4 || !view.every(Number.isFinite) || !(view[2]! > view[0]!) || !(view[3]! > view[1]!)) return null;
  return { viewBox: [view[0]!, view[1]!, view[2]!, view[3]!], rotation: normalizePdfRotation(proxy.rotate), userUnit };
}

function clear(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

function copyPixels(source: HTMLCanvasElement, target: HTMLCanvasElement) {
  const context = target.getContext("2d");
  if (!context) throw new Error("2D canvas unavailable");
  target.width = source.width;
  target.height = source.height;
  context.drawImage(source, 0, 0);
}

const bytesOf = (canvas: HTMLCanvasElement | null | undefined) => (canvas ? canvas.width * canvas.height * 4 : 0);

export function usePdfPage({ source, page, scale, canvas, offset, frame, detailCanvas, spareCanvas, spareDetailCanvas, turnScale }: {
  source: PdfPageSource | null;
  /** The original page, 1-based; null shows nothing. */
  page: number | null;
  /** Screen pixels per point of the page at scale 1. */
  scale: number;
  canvas: RefObject<HTMLCanvasElement | null>;
  offset?: { x: number; y: number };
  frame?: RefObject<HTMLElement | null>;
  detailCanvas?: RefObject<HTMLCanvasElement | null>;
  /** A second canvas laid as `canvas` is and hidden (`hidden`, same role and name): a zoom is drawn there, then they swap. */
  spareCanvas?: RefObject<HTMLCanvasElement | null>;
  /** A second tile canvas laid as `detailCanvas` is: the next tile is drawn there while the one shown stays. */
  spareDetailCanvas?: RefObject<HTMLCanvasElement | null>;
  /** The screen scale a page turned to is shown at, which the pages drawn ahead are drawn for; `scale` by default. */
  turnScale?: PdfPreviewScale;
}): PdfPageState {
  const renderText = source?.renderText ?? "screen";
  const pair = source?.pair;
  const key = source ? `${renderText}:${source.key}` : null;
  // The latest way to the bytes of this key: read when its document is loaded, never a reason to load again.
  const resolver = useRef(source?.url);
  resolver.current = source?.url;
  const turn = useRef<PdfPreviewScale>(scale);
  turn.current = turnScale ?? scale;
  // The base canvas's ceiling on this device, read once (a server render reads the desktop's).
  const [maxPixels] = useState(pdfBaseCanvasPixels);

  const [loaded, setLoaded] = useState<LoadedDocument | null>(null);
  const [shown, setShown] = useState<LoadedPage | null>(null);
  const [sourceFailure, setSourceFailure] = useState<{ key: string; failure: PdfPageFailure } | null>(null);
  const [pageFailure, setPageFailureState] = useState<{
    document: LoadedDocument; page: number; scale?: number; failure: PdfPageFailure;
  } | null>(null);
  const [opening, setOpening] = useState(false);
  const [rendering, setRenderingState] = useState(false);
  // What was last asked of each: every step of a zoom starts a render again, while one is already under way and no failure
  // is shown. Asking React for the same value right after a commit still costs a commit of its own, at every frame.
  const asked = useRef<{ rendering: boolean; failed: boolean }>({ rendering: false, failed: false });
  const setRendering = useCallback((value: boolean) => {
    if (asked.current.rendering === value) return;
    asked.current.rendering = value;
    setRenderingState(value);
  }, []);
  const setPageFailure = useCallback((value: Parameters<typeof setPageFailureState>[0]) => {
    if (value === null && !asked.current.failed) return;
    asked.current.failed = value !== null;
    setPageFailureState(value);
  }, []);
  const [painted, setPainted] = useState<{ page: LoadedPage; scale: number } | null>(null);

  // Only keep pixels across zooms of this exact page. Clear before the overlay of a different page can paint.
  const displayed = useRef<LoadedPage | null>(null);
  /** The canvas the page is drawn on: `canvas` until a zoom swaps it with the spare. */
  const drawn = useRef<HTMLCanvasElement | null>(null);
  /** The page painted last, whose operator lists are released once another page of its document is painted. */
  const paintedLast = useRef<LoadedPage | null>(null);
  // The canvases the page was last drawn for, and a count of those mounted since: a screen may mount the canvas after the
  // page is known (a message first), and the page is drawn on it then.
  const surfaces = useRef<{ canvas: HTMLCanvasElement | null; spare: HTMLCanvasElement | null }>({ canvas: null, spare: null });
  const [surfacesBound, setSurfacesBound] = useState(0);
  useLayoutEffect(() => {
    const element = canvas.current;
    const spare = spareCanvas?.current ?? null;
    displayed.current = null;
    drawn.current = element;
    clear(element);
    clear(spare);
    if (element && spare) {
      element.hidden = false;
      spare.hidden = true;
    }
    // The elements of this source, emptied when another is shown or when they leave the page (a canvas holds its pixels
    // until it is collected): never those `canvas` names by then.
    return () => {
      clear(element);
      clear(spare);
    };
  }, [canvas, spareCanvas, key, page, surfacesBound]);

  // The document loaded last, kept while no source is given (a screen between two of its requests, as the detail of a
  // poste while the next poste's plan resolves), and the one still loading: the same key given again draws from it,
  // never loads it again. Another key loading, or the hook unmounted, destroys them.
  const kept = useRef<KeptDocument | null>(null);
  const pendingLoad = useRef<Opening | null>(null);
  const held = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // StrictMode leaves and mounts again at once: only a reader still gone after this task lets its document go.
      queueMicrotask(() => {
        if (mounted.current) return;
        if (kept.current) release(kept.current);
        kept.current = null;
        if (pendingLoad.current) abandon(pendingLoad.current);
        pendingLoad.current = null;
      });
    };
  }, []);
  // The text layer and drawing refer to the same copy. Share only this viewer's
  // screen document, including its initial loading task, never another generation.
  const borrowText = useCallback(async (pdfKey: string) => {
    const expected = `screen:${pdfKey}`;
    const load = pendingLoad.current;
    if (load?.key === expected) await Promise.race([load.done.catch(() => null), load.cancelled]);
    const entry = kept.current;
    if (!mounted.current || entry?.key !== expected) return null;
    entry.users++;
    let returned = false;
    return { task: entry.task.pdf, release() {
      if (!returned) dropUser(entry);
      returned = true;
    } };
  }, []);

  // What waits for the member's gesture to end (a sharper page, a tile): a gesture keeps the main thread.
  const afterGesture = useRef(new Set<() => void>());
  /** Runs `work` now, or once the gesture under way ends; the function returned forgets it. */
  const whenFree = useCallback((work: () => void) => {
    if (!held.current) {
      work();
      return () => undefined;
    }
    afterGesture.current.add(work);
    return () => { afterGesture.current.delete(work); };
  }, []);
  const holdBackground = useCallback((value: boolean) => {
    held.current = value;
    kept.current?.loaded.previews.hold(value);
    if (value) return;
    const waiting = [...afterGesture.current];
    afterGesture.current.clear();
    for (const work of waiting) work();
  }, []);

  useEffect(() => {
    let active = true;
    setShown(null);
    setSourceFailure(null);
    setPageFailure(null);
    setRendering(false);
    if (key === null) {
      setOpening(false);
      return;
    }
    const previous = kept.current;
    if (previous?.key === key) {
      setLoaded(previous.loaded);
      setOpening(false);
      return;
    }
    if (previous) release(previous);
    kept.current = null;
    // The page painted last goes with its document, and the bounds pdf.js keeps on it: now, not once another page paints
    // (a source that fails to load paints none).
    const before = paintedLast.current;
    paintedLast.current = null;
    if (before) before.page.recordedBBoxes = null;
    setPainted(null);
    setLoaded(null);
    setOpening(true);
    let load = pendingLoad.current;
    if (load?.key !== key) {
      if (load) abandon(load);
      let cancel!: () => void;
      const cancelled = new Promise<void>(resolve => { cancel = resolve; });
      const started: Opening = { cancelled, cancel, key, task: null, abandoned: false, done: Promise.resolve(null) };
      started.done = (async () => {
        const url = await (resolver.current?.() ?? Promise.resolve(null));
        if (!url || started.abandoned) return null;
        const task = await openPlanPage(url, renderText, pair);
        if (started.abandoned) {
          void task.destroy().catch(() => undefined);
          return null;
        }
        started.task = task;
        let document: PDFDocumentProxy;
        try {
          document = await task.pdf.promise;
        } catch (error) {
          // A load that failed is let go here: nothing else holds its task once the load is settled.
          stopTask(started);
          throw error;
        }
        if (started.abandoned) return null;
        const previews = new PdfPagePreviews(document);
        previews.hold(held.current);
        const loadedNow = { key, document, previews };
        kept.current = { key, task, loaded: loadedNow, users: 1 };
        return loadedNow;
      })();
      // Settled, the load is no longer under way: a key without an address, or a failure, is asked again next time.
      const done = () => { if (pendingLoad.current === started) pendingLoad.current = null; };
      started.done.then(done, done);
      pendingLoad.current = started;
      load = started;
    }
    load.done.then((loadedNow) => {
      if (!active) return;
      if (loadedNow) setLoaded(loadedNow);
      else setSourceFailure({ key, failure: "unavailable" });
      setOpening(false);
    }, () => {
      if (!active) return;
      setSourceFailure({ key, failure: "load_failed" });
      setOpening(false);
    });
    return () => {
      // A load still under way goes on while no other key is asked (`pendingLoad`); this request no longer answers.
      active = false;
    };
  }, [key, pair, renderText, setPageFailure, setRendering]);

  useEffect(() => {
    setShown(null);
    setPageFailure(null);
    // The render of the previous page was cancelled with it: nothing renders until this page is read.
    setRendering(false);
    // A document loaded for the previous source answers nothing once another is requested.
    if (!loaded || loaded.key !== key || page === null) return;
    // The page about to be shown keeps what pdf.js parsed of it: the pages drawn ahead never clean it up.
    loaded.previews.showing(page);
    let active = true;
    loaded.document.getPage(page).then((proxy) => {
      if (!active) return;
      const unit = proxy.getViewport({ scale: 1 });
      setShown({ key: loaded.key, number: page, page: proxy, size: { width: unit.width, height: unit.height },
        geometry: geometryOf(proxy) });
    }).catch(() => {
      if (!active) return;
      clear(canvas.current);
      setRendering(false);
      setPageFailure({ document: loaded, page, failure: "page_missing" });
    });
    return () => {
      active = false;
    };
  }, [loaded, key, page, canvas, setPageFailure, setRendering]);

  useLayoutEffect(() => {
    const element = canvas.current;
    surfaces.current = { canvas: element, spare: spareCanvas?.current ?? null };
    if (!shown || !loaded || shown.key !== key || loaded.key !== key || shown.number !== page || !element) return;
    const dpr = Math.min(window.devicePixelRatio || 1, PDF_MAX_DEVICE_PIXEL_RATIO);
    const backing = pdfCanvasScale(shown.size, scale, dpr, maxPixels);
    if (!(backing > 0)) return;
    const spare = spareCanvas?.current ?? null;
    const front = spare && drawn.current === spare ? spare : element;
    const back = spare ? (front === element ? spare : element) : null;

    // Apply the same CSS scale as the measurement overlay before the next browser paint.
    for (const surface of [element, spare]) {
      if (!surface) continue;
      surface.style.width = `${shown.size.width * scale}px`;
      surface.style.height = `${shown.size.height * scale}px`;
    }
    let viewport: ReturnType<PDFPageProxy["getViewport"]>;
    let pixels: ReturnType<typeof pdfCanvasPixels>;
    try {
      viewport = shown.page.getViewport({ scale: backing });
      pixels = pdfCanvasPixels(viewport.width, viewport.height, maxPixels);
      if (pixels.ratio < 1) viewport = shown.page.getViewport({ scale: backing * pixels.ratio });
    } catch {
      setRendering(false);
      setPageFailure({ document: loaded, page: shown.number, scale, failure: "render_failed" });
      return;
    }
    const bytes = pixels.width * pixels.height * 4;
    const retained = displayed.current === shown;
    // The page drawn already has the pixels this scale asks (a zoom past the ceiling): nothing is drawn or reserved, and
    // the pages drawn ahead stay.
    const reused = retained && front.width === pixels.width && front.height === pixels.height;
    const preview = retained ? null : loaded.previews.take(shown.number, scale);
    if (!reused) {
      // Reserve room for both the displayed bitmap and its sharp replacement.
      const retainedBytes = retained ? bytesOf(front) : 0;
      const previewBytes = preview ? bytesOf(preview) : 0;
      loaded.previews.pause(retained || preview ? bytes + Math.max(bytes, retainedBytes, previewBytes) : bytes);
    }
    // The bounds of the page's operations, by which a tile draws only what reaches it, are recorded once per page (pdf.js
    // would not record them again either), on its first render, whatever its scale. pdf.js keeps them in 256ths of the
    // page, whatever the scale they were recorded at: bounds recorded on the fitted page give a tile at 4 × and 16 × the
    // same pixels as every operation run (takeoff:plan-viewer-bench). Recording adds 0.1 to 0.2 s to a heavy plan's first
    // render, and a poste opened is brought to and zoomed: the first zoom's tile then goes without waiting for its sharp
    // page. A first render stopped part way records again on the next (forgetPartialBounds).
    let active = true;
    let task: RenderTask | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let forgetSharpen: () => void = () => undefined;
    /** The spare canvas while this view draws on it: emptied when the view goes first. */
    let drawingOnBack = false;
    /** This view's render records the page's bounds and has not completed. */
    let recording = false;
    setPageFailure(null);
    setRendering(true);

    const complete = () => {
      displayed.current = shown;
      // Another page of this document painted: what pdf.js parsed of the one before is released (parsed again if shown),
      // and the bounds it recorded, which pdf.js keeps on the page for the document's life (its cleanup leaves them).
      const before = paintedLast.current;
      paintedLast.current = shown;
      if (before && before.key === shown.key && before.page !== shown.page) {
        before.page.recordedBBoxes = null;
        before.page.cleanup?.();
      }
      setPainted({ page: shown, scale });
      setRendering(false);
    };
    // A render stopped part way leaves bounds for part of the page (pdf.js keeps them even then): a tile filtered by them
    // would lose the rest. They are forgotten at once, before another render of the page asks whether they exist.
    const forgetPartialBounds = () => {
      if (recording) shown.page.recordedBBoxes = null;
      recording = false;
    };
    const fail = () => {
      if (!active) return;
      setPageFailure({ document: loaded, page: shown.number, scale, failure: "render_failed" });
      setRendering(false);
    };

    const render = async () => {
      // A replacement is drawn hidden so an unfinished zoom cannot erase the last complete page: on the spare canvas,
      // swapped in when complete, or off-screen and copied.
      const replacing = displayed.current === shown;
      const target = !replacing ? front : back ?? element.ownerDocument.createElement("canvas");
      recording = !recordedOperationBounds(shown.page);
      drawingOnBack = target === back;
      try {
        target.width = pixels.width;
        target.height = pixels.height;
        task = shown.page.render({ canvas: target, viewport, recordOperations: recording });
        await task.promise;
        recording = false;
        if (!active) return;
        if (target === back) {
          back.hidden = false;
          front.hidden = true;
          clear(front);
          drawn.current = back;
          drawingOnBack = false;
        } else if (target !== front) {
          displayed.current = null;
          copyPixels(target, front);
        }
        complete();
      } catch {
        forgetPartialBounds();
        if (active && target === back) {
          clear(back);
          drawingOnBack = false;
        }
        fail();
      } finally {
        if (target !== front && target !== back) clear(target);
      }
    };

    try {
      if (preview) {
        try {
          copyPixels(preview, front);
          displayed.current = shown;
        } catch {
          // A failed copy can leave the destination blank. Draw the requested PDF directly.
          displayed.current = null;
        } finally {
          clear(preview);
        }
      }
      if (displayed.current === shown && front.width === pixels.width && front.height === pixels.height) {
        complete();
        // A page shown from its preview (a screen of one pixel per CSS pixel) has no bounds of its operations: the pages
        // drawn ahead record none, which costs a third more per page drawn, turned to or not (takeoff:plan-viewer-bench).
        // It is drawn again hidden once the view rests, its preview shown meanwhile, and records them: the tile of its first
        // deep zoom then goes without its whole page drawn first.
        if (!recordedOperationBounds(shown.page)) {
          timer = setTimeout(() => { forgetSharpen = whenFree(() => { void render(); }); }, SHARPEN_DELAY_MS);
        }
      } else if (retained) {
        // The sharper page waits for the zoom to rest, and for the member's gesture to end.
        timer = setTimeout(() => { forgetSharpen = whenFree(() => { void render(); }); }, SHARPEN_DELAY_MS);
      } else {
        void render();
      }
    } catch {
      fail();
    }
    return () => {
      active = false;
      clearTimeout(timer);
      forgetSharpen();
      task?.cancel();
      forgetPartialBounds();
      // The spare canvas goes back empty before the next view may draw on it.
      if (drawingOnBack) clear(back);
    };
  }, [shown, loaded, key, page, scale, canvas, spareCanvas, maxPixels, setPageFailure, setRendering, whenFree, surfacesBound]);

  // The frame's size as laid out last: a tile is placed from it, never from a measure forced right after a style write.
  const [frameSize, setFrameSize] = useState<{ width: number; height: number } | null>(null);
  const tiles = useRef<PdfDetailTiles | null>(null);
  /** Counts the tile canvases bound: a tile is asked again once they are there. */
  const [tilesBound, setTilesBound] = useState(0);
  const tileJob = useRef<TileJob | null>(null);
  /** What follows a tile drawn: the pages ahead resume, as the view current then says. */
  const afterTile = useRef<() => void>(() => undefined);
  // The frame and the canvases as the page has them now, checked after each render: a screen may mount them after the
  // reader (a message first, the plan once read: the vector viewer), or mount them again. The tiles and the frame's
  // observer follow the elements, never the ref objects, which stay the same.
  const bound = useRef<Bound>(UNBOUND);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- after each render, on purpose; its updates only follow a change of element
  useLayoutEffect(() => {
    const was = bound.current;
    const now: Bound = { frame: frame?.current ?? null, observer: was.observer, tile: detailCanvas?.current ?? null,
      spareTile: spareDetailCanvas?.current ?? null, canvas: canvas.current, spare: spareCanvas?.current ?? null };
    if (now.canvas !== surfaces.current.canvas || now.spare !== surfaces.current.spare) setSurfacesBound((count) => count + 1);
    if (now.tile !== was.tile || now.spareTile !== was.spareTile) {
      tileJob.current?.cancel();
      tileJob.current = null;
      tiles.current?.clear();
      const surfaces = [now.tile, now.spareTile].filter((surface): surface is HTMLCanvasElement => !!surface);
      tiles.current = surfaces.length ? new PdfDetailTiles(surfaces, maxPixels === PDF_MAX_CANVAS_PIXELS) : null;
      setTilesBound((count) => count + 1);
    }
    if (now.frame !== was.frame) {
      was.observer?.disconnect();
      now.observer = null;
      const element = now.frame;
      if (element) {
        const measure = () => setFrameSize((value) => value?.width === element.clientWidth && value.height === element.clientHeight
          ? value : { width: element.clientWidth, height: element.clientHeight });
        measure();
        if (typeof ResizeObserver !== "undefined") {
          now.observer = new ResizeObserver(measure);
          now.observer.observe(element);
        }
      } else setFrameSize(null);
    }
    bound.current = now;
  });
  useLayoutEffect(() => () => {
    const was = bound.current;
    bound.current = UNBOUND;
    tileJob.current?.cancel();
    tileJob.current = null;
    tiles.current?.clear();
    tiles.current = null;
    was.observer?.disconnect();
    // A canvas holds its pixels until it is collected: the reader leaving empties the ones it drew on.
    clear(was.canvas);
    clear(was.spare);
  }, []);

  const x = offset?.x ?? 0;
  const y = offset?.y ?? 0;
  useLayoutEffect(() => {
    const set = tiles.current;
    const current = loaded && shown && loaded.key === key && shown.key === key && shown.number === page ? shown : null;
    // The tile shown stays over its part of the page, at the page's new scale, until another replaces it.
    set?.follow(current?.page ?? null, scale);
    const job = tileJob.current;
    if (job && job.page !== current?.page) {
      job.cancel();
      tileJob.current = null;
    }
    if (!current || !loaded) return;
    const { previews } = loaded;
    const paintedHere = painted?.page === current && painted.scale === scale;
    const baseBytes = () => bytesOf(drawn.current ?? canvas.current);
    const resume = () => {
      if (paintedHere) previews.resume(current.number, turn.current, baseBytes() + (set?.bytes ?? 0));
    };
    afterTile.current = resume;
    // A tile is drawn over a page already painted: at this scale, or at another while pdf.js knows the bounds of its
    // operations (the tile then takes a fraction of the page's render and need not wait for it).
    if (!set || painted?.page !== current || !(paintedHere || recordedOperationBounds(current.page))) {
      if (paintedHere) resume();
      return;
    }
    const element = frame?.current;
    const size = frameSize ?? (element ? { width: element.clientWidth, height: element.clientHeight } : null);
    const detail = size ? preparePdfDetail(current.page, scale, size, { x, y }, maxPixels) : null;
    if (!detail) {
      tileJob.current?.cancel();
      tileJob.current = null;
      // The page painted at this scale is sharp enough: the tile goes. Until then, the tile stretched keeps its part.
      if (paintedHere) set.clear();
      resume();
      return;
    }
    if (set.restore(current.page, detail)) {
      tileJob.current?.cancel();
      tileJob.current = null;
      resume();
      return;
    }
    // The tile being drawn still covers what is shown now: it goes on.
    if (job && job.page === current.page && job.detail.density + 1e-9 >= detail.density && pdfDetailCovers(job.detail, detail)) return;
    job?.cancel();
    previews.pause(baseBytes() + set.bytes);
    const ready = Promise.withResolvers<boolean>();
    // Keep the spare intact if the gesture is reversed before any drawing starts.
    let drawing: HTMLCanvasElement | null = null;
    let task: RenderTask | undefined;
    let cancelled = false;
    let forgetStart: () => void = () => undefined;
    const start = () => {
      const target = set.target();
      drawing = target;
      previews.pause(baseBytes() + set.bytes + detail.bytes);
      task = detail.render(target);
      task.promise.then(() => {
        if (cancelled) return;
        tileJob.current = null;
        set.show(target, current.page, detail);
        ready.resolve(true);
        afterTile.current();
      }, () => {
        if (cancelled) return;
        tileJob.current = null;
        clear(target);
        ready.resolve(false);
        afterTile.current();
      });
    };
    // The tile waits for the view to rest, and for the member's gesture to end.
    const timer = setTimeout(() => { forgetStart = whenFree(start); }, TILE_DELAY_MS);
    tileJob.current = {
      page: current.page, detail, ready: ready.promise,
      cancel: () => {
        ready.resolve(false);
        cancelled = true;
        clearTimeout(timer);
        forgetStart();
        task?.cancel();
        clear(drawing);
      },
    };
  }, [canvas, frame, frameSize, key, loaded, maxPixels, page, painted, scale, shown, tilesBound, whenFree, x, y]);

  // Nothing is drawn ahead once the page changes or the reader leaves; the tile of a page that left is stopped.
  useEffect(() => () => {
    tileJob.current?.cancel();
    tileJob.current = null;
    loaded?.previews.pause();
  }, [loaded, key, page]);

  // What is reported belongs to the source requested now, never to the previous one.
  const document = loaded?.key === key ? loaded : null;
  const current = shown && document && shown.key === key && shown.number === page ? shown : null;
  const hashDocument = useMemo(() => document ? async () => {
      const bytes = await document.document.getData();
      const source = bytes.buffer instanceof ArrayBuffer ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : bytes.slice();
      const digest = await crypto.subtle.digest("SHA-256", source);
      return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  } : undefined, [document]);
  const optionalContent = useMemo(() => document ? () => document.document.getOptionalContentConfig() : undefined, [document]);
  const drawnCanvas = useMemo(() => ({ get current() { return drawn.current ?? canvas.current; } }), [canvas]);
  const currentPageFailure = pageFailure?.document === document && pageFailure.page === page
    && (pageFailure.scale === undefined || pageFailure.scale === scale) ? pageFailure.failure : null;
  return {
    size: current?.size ?? null,
    geometry: current?.geometry ?? null,
    pageCount: document?.document.numPages ?? null,
    loading: opening || (document !== null && page !== null && current === null && pageFailure === null),
    // A failure never coexists with a render in progress.
    rendering: rendering && sourceFailure === null && pageFailure === null,
    pendingDetail: () => tileJob.current?.ready,
    painted: painted !== null && painted.page === current && painted.scale === scale && !rendering && !pageFailure,
    failure: sourceFailure?.failure ?? pageFailure?.failure ?? null,
    currentFailure: sourceFailure?.key === key ? sourceFailure.failure : currentPageFailure,
    contentHash: current ? hashDocument : undefined,
    pdfPage:current?.page??null,
    pdfDocument: current ? document?.document : null,
    borrowText: source && renderText === "screen" ? borrowText : undefined,
    // Layers belong to the loaded document. Keep their reader stable while the next page is loading,
    // so the hand tools can reuse a previous sheet. A source change drops it with the document.
    optionalContent,
    drawnCanvas,
    holdBackground,
  };
}
