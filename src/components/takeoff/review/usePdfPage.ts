"use client";

import { useCallback, useEffect, useMemo, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";

import {
  normalizePdfRotation,
  pdfCanvasPixels,
  pdfCanvasScale,
  type PdfPageFailure,
  type PdfPageRotation,
  type PdfPageSize,
} from "@/lib/takeoff/pdf-page-geometry";

import { preparePdfDetail } from "./pdf-visible-detail";
import { PdfPagePreviews } from "./pdf-page-previews";
import { openPlanPdf } from "@/lib/takeoff/plan-pdf-client";

export type { PdfPageFailure } from "@/lib/takeoff/pdf-page-geometry";

/**
 * The page reader of the review (lot 5, extracted from the vector viewer): one PDF loaded at a time, one page of it
 * drawn on a canvas at the screen's scale, whether or not an analysis read vectors on it (a scanned plan, a reading with
 * no vector page). The caller says which bytes to show (`source`), which original page (1-based) and at which scale; it
 * draws its own marks over the canvas from the page's size at scale 1 (the visible page, rotation applied).
 *
 * - A new source clears the canvas at once, stops the previous load and the render in progress, and is never drawn under
 *   another source's page: a document answers only for the key it was loaded for. No source (a screen between two of its
 *   requests) shows nothing and keeps the document loaded last: the same key given again is drawn, not loaded again.
 * - The canvas is drawn under the pixel ceiling (pdf-page-geometry.ts) and stretched beyond.
 * - The URL is asked once per source, when its document is loaded (a private URL with a short life, validated by the
 *   server at that request); nothing is fetched while no source is given.
 */

export type PdfPageSource = {
  /** The identity of the bytes: two sources with one key are the same document. */
  key: string;
  /** The address of the bytes, asked when the document is loaded; null when there is none to show. */
  url: () => Promise<string | null>;
};

/** What pdf.js reads of the page shown: its view box (CropBox), its own rotation and its UserUnit. */
export type PdfPageGeometry = { viewBox: readonly [number, number, number, number]; rotation: PdfPageRotation; userUnit: number };

export type PdfPageState = {
  pdfPage?:PDFPageProxy|null;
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
  failure: PdfPageFailure | null;
  /** A failure attributed to the current document and page, including on the first render of a new request. */
  currentFailure: PdfPageFailure | null;
  /** SHA-256 of the current document, read on demand for a decision tied to its exact revision. */
  contentHash?: () => Promise<string>;
  /** The current document's optional-content configuration (the layers shown), read on demand. */
  optionalContent?: () => ReturnType<PDFDocumentProxy["getOptionalContentConfig"]>;
};

type LoadedDocument = { key: string; document: PDFDocumentProxy; previews: PdfPagePreviews };
type LoadedPage = { key: string; number: number; page: PDFPageProxy; size: PdfPageSize; geometry: PdfPageGeometry | null };
type KeptDocument = { key: string; task: PDFDocumentLoadingTask; loaded: LoadedDocument };

function release({ task, loaded }: KeptDocument) {
  loaded.previews.dispose();
  void task.destroy().catch(() => undefined);
}

/** The page's geometry when pdf.js gives one that is whole (four finite numbers of a view box, a positive UserUnit). */
function geometryOf(proxy: PDFPageProxy): PdfPageGeometry | null {
  const view = Array.isArray(proxy.view) ? proxy.view : [];
  const userUnit = typeof proxy.userUnit === "number" && proxy.userUnit > 0 ? proxy.userUnit : 1;
  if (view.length !== 4 || !view.every(Number.isFinite) || !(view[2]! > view[0]!) || !(view[3]! > view[1]!)) return null;
  return { viewBox: [view[0]!, view[1]!, view[2]!, view[3]!], rotation: normalizePdfRotation(proxy.rotate), userUnit };
}

function clear(canvas: HTMLCanvasElement | null) {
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

export function usePdfPage({ source, page, scale, canvas, offset, frame, detailCanvas }: {
  source: PdfPageSource | null;
  /** The original page, 1-based; null shows nothing. */
  page: number | null;
  /** Screen pixels per point of the page at scale 1. */
  scale: number;
  canvas: RefObject<HTMLCanvasElement | null>;
  offset?: { x: number; y: number };
  frame?: RefObject<HTMLElement | null>;
  detailCanvas?: RefObject<HTMLCanvasElement | null>;
}): PdfPageState {
  const key = source?.key ?? null;
  // The latest way to the bytes of this key: read when its document is loaded, never a reason to load again.
  const resolver = useRef(source?.url);
  resolver.current = source?.url;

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
  useLayoutEffect(() => {
    displayed.current = null;
    clear(canvas.current);
  }, [canvas, key, page]);

  // The document loaded last, kept while no source is given (a screen between two of its requests, as the detail of a
  // poste while the next poste's plan resolves): the same key given again draws from it, never loads it again. Another
  // key loading, or the hook unmounted, destroys it.
  const kept = useRef<KeptDocument | null>(null);
  useEffect(() => () => {
    if (kept.current) release(kept.current);
    kept.current = null;
  }, []);

  useEffect(() => {
    let active = true;
    /** The load of this key while it is under way; handed to `kept` once its document is read. */
    let task: PDFDocumentLoadingTask | undefined;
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
    setLoaded(null);
    setOpening(true);
    void (resolver.current?.() ?? Promise.resolve(null))
      .then(async (url) => {
        if (!active) return;
        if (!url) {
          setSourceFailure({ key, failure: "unavailable" });
          setOpening(false);
          return;
        }
        task = await openPlanPdf(url);
        if (!active) {
          void task.destroy().catch(() => undefined);
          return;
        }
        const document = await task.promise;
        if (!active) return;
        const loadedNow = { key, document, previews: new PdfPagePreviews(document) };
        kept.current = { key, task, loaded: loadedNow };
        task = undefined;
        setLoaded(loadedNow);
        setOpening(false);
      })
      .catch(() => {
        if (!active) return;
        setSourceFailure({ key, failure: "load_failed" });
        setOpening(false);
      });
    return () => {
      active = false;
      // A load still under way when the key changes is stopped; a document loaded is kept (see `kept`).
      void task?.destroy().catch(() => undefined);
    };
  }, [key, setPageFailure, setRendering]);

  useEffect(() => {
    setShown(null);
    setPageFailure(null);
    // The render of the previous page was cancelled with it: nothing renders until this page is read.
    setRendering(false);
    // A document loaded for the previous source answers nothing once another is requested.
    if (!loaded || loaded.key !== key || page === null) return;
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
    if (!shown || !loaded || shown.key !== key || loaded.key !== key || shown.number !== page || !element) return;
    const backing = pdfCanvasScale(shown.size, scale, window.devicePixelRatio);
    if (!(backing > 0)) return;

    // Apply the same CSS scale as the measurement overlay before the next browser paint.
    element.style.width = `${shown.size.width * scale}px`;
    element.style.height = `${shown.size.height * scale}px`;
    let viewport: ReturnType<PDFPageProxy["getViewport"]>;
    let pixels: ReturnType<typeof pdfCanvasPixels>;
    try {
      viewport = shown.page.getViewport({ scale: backing });
      pixels = pdfCanvasPixels(viewport.width, viewport.height);
      if (pixels.ratio < 1) viewport = shown.page.getViewport({ scale: backing * pixels.ratio });
    } catch {
      setRendering(false);
      setPageFailure({ document: loaded, page: shown.number, scale, failure: "render_failed" });
      return;
    }
    const bytes = pixels.width * pixels.height * 4;
    const retained = displayed.current === shown;
    const preview = retained ? null : loaded.previews.take(shown.number, scale);
    // Reserve room for both the displayed bitmap and its sharp replacement.
    const retainedBytes = retained ? element.width * element.height * 4 : 0;
    const previewBytes = preview ? preview.width * preview.height * 4 : 0;
    loaded.previews.pause(retained || preview ? bytes + Math.max(bytes, retainedBytes, previewBytes) : bytes);
    let active = true;
    let task: RenderTask | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setPageFailure(null);
    setRendering(true);

    const complete = () => {
      displayed.current = shown;
      setPainted({ page: shown, scale });
      setRendering(false);
    };
    const fail = () => {
      if (!active) return;
      setPageFailure({ document: loaded, page: shown.number, scale, failure: "render_failed" });
      setRendering(false);
    };

    const render = async () => {
      // Render a replacement off-screen so an unfinished zoom cannot erase the last complete page.
      const target = displayed.current === shown ? element.ownerDocument.createElement("canvas") : element;
      try {
        target.width = pixels.width;
        target.height = pixels.height;
        task = shown.page.render({ canvas: target, viewport });
        await task.promise;
        if (!active) return;
        if (target !== element) {
          displayed.current = null;
          copyPixels(target, element);
        }
        complete();
      } catch {
        fail();
      } finally {
        if (target !== element) clear(target);
      }
    };

    try {
      if (preview) {
        try {
          copyPixels(preview, element);
          displayed.current = shown;
        } catch {
          // A failed copy can leave the destination blank. Draw the requested PDF directly.
          displayed.current = null;
        } finally {
          clear(preview);
        }
      }
      if (displayed.current === shown && element.width === pixels.width && element.height === pixels.height) {
        complete();
      } else if (retained) {
        timer = setTimeout(() => { void render(); }, 160);
      } else {
        void render();
      }
    } catch {
      fail();
    }
    return () => {
      active = false;
      clearTimeout(timer);
      task?.cancel();
    };
  }, [shown, loaded, key, page, scale, canvas, setPageFailure, setRendering]);

  const x = offset?.x ?? 0;
  const y = offset?.y ?? 0;
  useLayoutEffect(() => {
    const base = canvas.current;
    if (!loaded || loaded.key !== key || !shown || shown.number !== page || painted?.page !== shown ||
      painted.scale !== scale || !base) return;
    const { previews } = loaded;
    const baseBytes = base.width * base.height * 4;
    const tile = detailCanvas?.current;
    const bounds = frame?.current;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let task: RenderTask | undefined;
    let revision = 0;

    const update = () => {
      const current = ++revision;
      clearTimeout(timer);
      task?.cancel();
      if (tile) {
        tile.hidden = true;
        clear(tile);
      }
      const detail = tile && bounds ? preparePdfDetail(shown.page, scale, base, bounds, { x, y }) : null;
      if (!detail || !tile) {
        previews.resume(shown.number, scale, baseBytes);
        return;
      }
      previews.pause(baseBytes + detail.bytes * 2);
      timer = setTimeout(async () => {
        let detailBytes = 0;
        try {
          task = detail.render(tile);
          await task.promise;
          if (!active || current !== revision) return;
          tile.hidden = false;
          detailBytes = detail.bytes;
        } catch {
          if (active && current === revision) clear(tile);
        } finally {
          if (active && current === revision) previews.resume(shown.number, scale, baseBytes + detailBytes);
        }
      }, 150);
    };
    update();
    // A height-only resize can expose a different part of a magnified plan.
    let viewportHeight = bounds?.clientHeight;
    const observer = tile && bounds && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => {
      if (active && bounds.clientHeight !== viewportHeight) {
        viewportHeight = bounds.clientHeight;
        update();
      }
    }) : null;
    if (bounds) observer?.observe(bounds);
    return () => {
      active = false;
      observer?.disconnect();
      clearTimeout(timer);
      task?.cancel();
      if (tile) {
        tile.hidden = true;
        clear(tile);
      }
      previews.pause();
    };
  }, [canvas, detailCanvas, frame, key, loaded, page, painted, scale, shown, x, y]);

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
  const currentPageFailure = pageFailure?.document === document && pageFailure.page === page
    && (pageFailure.scale === undefined || pageFailure.scale === scale) ? pageFailure.failure : null;
  return {
    size: current?.size ?? null,
    geometry: current?.geometry ?? null,
    pageCount: document?.document.numPages ?? null,
    loading: opening || (document !== null && page !== null && current === null && pageFailure === null),
    // A failure never coexists with a render in progress.
    rendering: rendering && sourceFailure === null && pageFailure === null,
    painted: painted !== null && painted.page === current && painted.scale === scale && !rendering && !pageFailure,
    failure: sourceFailure?.failure ?? pageFailure?.failure ?? null,
    currentFailure: sourceFailure?.key === key ? sourceFailure.failure : currentPageFailure,
    contentHash: current ? hashDocument : undefined,
    pdfPage:current?.page??null,
    optionalContent: current ? optionalContent : undefined,
  };
}
