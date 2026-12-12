"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  LoaderCircle,
  Minus,
  Plus,
} from "lucide-react";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
} from "pdfjs-dist";
import { pdfCanvasPixels, pdfCanvasScale, type PdfPageSize } from "@/lib/takeoff/pdf-page-geometry";
import { hasCommercialQuoteCover } from "@/lib/affaires/intake-commercial-quote";

import dynamic from "next/dynamic";
import type { PlanScaleSource } from "./PlanZoneEditor";

const PlanZoneEditor = dynamic(() => import("./PlanZoneEditor"), { ssr: false });
const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const FITTED_VIEW: {
  zoom: number;
  anchor: { x: number; y: number; clientX: number; clientY: number } | null;
} = { zoom: 1, anchor: null };

/** Canvas rendering also works in browsers that do not provide a native PDF plugin. */
export function IntakePdfPreview({ url, name, target, onQuoteCover, scales }: { scales?: PlanScaleSource; url: string; name: string; target?: { page: number }; onQuoteCover?: () => void }) {
  const instructionsId = useId();
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [view, setView] = useState(FITTED_VIEW);
  const { zoom } = view;
  const [width, setWidth] = useState(0);
  const [loadedPage, setLoadedPage] = useState<{
    pdf: PDFDocumentProxy; number: number; source: PDFPageProxy; size: PdfPageSize;
  } | null>(null);
  const [paintedPage, setPaintedPage] = useState<PDFPageProxy | null>(null);
  const [error, setError] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const displayedPage = useRef<PDFPageProxy | null>(null);
  const currentPage = loadedPage && loadedPage.pdf === pdf && loadedPage.number === page ? loadedPage : null;
  const scale = currentPage && width > 0 ? Math.max(0.05, (width - 32) / currentPage.size.width) * zoom : 0;
  const ready = currentPage !== null && paintedPage === currentPage.source && !error;

  // Reuse the displayed PDF for older proposals. No second request or persisted change.
  useEffect(() => {
    if (!onQuoteCover || page !== 1 || !ready || !paintedPage?.streamTextContent) return;
    const reader = paintedPage.streamTextContent().getReader();
    let active = true;
    async function readCover() {
      let text = "";
      while (active && text.length < 6000) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const item of value.items) {
          if ("str" in item) text += item.str.slice(0, 6000) + " ";
          if (text.length >= 6000) break;
        }
      }
      if (active && hasCommercialQuoteCover(text)) onQuoteCover?.();
    }
    void readCover().catch(() => undefined).finally(() => reader.cancel().catch(() => undefined));
    return () => { active = false; void reader.cancel().catch(() => undefined); };
  }, [onQuoteCover, page, ready, paintedPage]);

  const changeZoom = useCallback((update: (zoom: number) => number, point?: { clientX: number; clientY: number }) => {
    const rect = point ? canvas.current?.getBoundingClientRect() : undefined;
    const anchor = point && rect && rect.width > 0 && rect.height > 0 ? {
      x: (point.clientX - rect.left) / rect.width,
      y: (point.clientY - rect.top) / rect.height,
      clientX: point.clientX,
      clientY: point.clientY,
    } : null;
    setView(prior => {
      const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, update(prior.zoom)));
      return zoom === prior.zoom ? prior : { zoom, anchor };
    });
  }, []);

  useLayoutEffect(() => {
    const viewport = container.current;
    const rect = canvas.current?.getBoundingClientRect();
    const { anchor } = view;
    if (!viewport || !rect || !anchor) return;
    viewport.scrollLeft += rect.left + rect.width * anchor.x - anchor.clientX;
    viewport.scrollTop += rect.top + rect.height * anchor.y - anchor.clientY;
  }, [view]);

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    setPdf(null);
    setPage(1);
    setView(FITTED_VIEW);
    setLoadedPage(null);
    setPaintedPage(null);
    setError("");
    void import("pdfjs-dist")
      .then(async (pdfjs) => {
        if (!active) return;
        pdfjs.GlobalWorkerOptions.workerSrc = new URL(
          "pdfjs-dist/build/pdf.worker.min.mjs",
          import.meta.url,
        ).toString();
        const assetRoot = new URL("/assets/pdfjs/", window.location.origin)
          .href;
        task = pdfjs.getDocument({
          url,
          useSystemFonts: true,
          cMapUrl: `${assetRoot}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${assetRoot}standard_fonts/`,
          wasmUrl: `${assetRoot}wasm/`,
          iccUrl: `${assetRoot}iccs/`,
        });
        const document = await task.promise;
        if (active) setPdf(document);
      })
      .catch(() => {
        if (active) {
          setError(
            "Impossible d’afficher ce PDF. Vous pouvez le télécharger ou l’ouvrir dans Drive.",
          );
        }
      });
    return () => {
      active = false;
      void task?.destroy().catch(() => undefined);
    };
  }, [url]);
  useEffect(() => {
    if (pdf && target && target.page >= 1 && target.page <= pdf.numPages) {
      setPage(target.page);
      setView(FITTED_VIEW);
    }
  }, [pdf, target]);
  useEffect(() => {
    if (!pdf) return;
    let active = true;
    setError("");
    void pdf
      .getPage(page)
      .then((source) => {
        if (!active) return;
        const { width, height } = source.getViewport({ scale: 1 });
        setLoadedPage({ pdf, number: page, source, size: { width, height } });
      })
      .catch(() => {
        if (active) setError("Cette page du PDF n’a pas pu être affichée.");
      });
    return () => { active = false; };
  }, [pdf, page]);

  useEffect(() => {
    const element = canvas.current;
    if (!currentPage || !(scale > 0) || !element) return;
    const { source, size } = currentPage;
    const alreadyPainted = displayedPage.current === source;
    let active = true;
    let task: RenderTask | undefined;
    const paint = async () => {
      // Keep the last complete bitmap visible at the new CSS size while PDF.js redraws it.
      const target = element.ownerDocument.createElement("canvas");
      try {
        const backing = pdfCanvasScale(size, scale, window.devicePixelRatio);
        let viewport = source.getViewport({ scale: backing });
        const pixels = pdfCanvasPixels(viewport.width, viewport.height);
        if (pixels.ratio < 1) viewport = source.getViewport({ scale: backing * pixels.ratio });
        target.width = pixels.width;
        target.height = pixels.height;
        task = source.render({ canvas: target, viewport });
        await task.promise;
        if (!active) return;
        const context = element.getContext("2d");
        if (!context) throw new Error("2D canvas unavailable");
        element.width = target.width;
        element.height = target.height;
        context.drawImage(target, 0, 0);
        displayedPage.current = source;
        setPaintedPage(source);
        setError("");
      } catch {
        if (active) setError("Cette page du PDF n’a pas pu être affichée.");
      } finally {
        target.width = 0;
        target.height = 0;
      }
    };
    const timer = alreadyPainted ? window.setTimeout(() => { void paint(); }, 150) : undefined;
    if (!alreadyPainted) void paint();
    return () => {
      active = false;
      window.clearTimeout(timer);
      task?.cancel();
    };
  }, [currentPage, scale]);

  useEffect(() => {
    const viewport = container.current;
    if (!viewport || !ready) return;
    let drag: { pointerId: number; x: number; y: number; left: number; top: number } | null = null;
    const stopDrag = () => {
      const pointerId = drag?.pointerId;
      drag = null;
      delete viewport.dataset.dragging;
      if (pointerId !== undefined && viewport.hasPointerCapture(pointerId)) viewport.releasePointerCapture(pointerId);
    };
    const releaseHand = () => {
      delete viewport.dataset.hand;
      stopDrag();
    };
    const onWheel = (event: WheelEvent) => {
      // Even a horizontal trackpad swipe usually contains a small vertical delta.
      // Let the viewport scroll natively on both axes. Chromium sends pinches as Ctrl+wheel.
      if ((!event.ctrlKey && !event.metaKey) || !event.deltaY || event.shiftKey) return;
      event.preventDefault();
      if (drag) return;
      viewport.focus({ preventScroll: true });
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? viewport.clientHeight : 1;
      const factor = Math.exp(Math.max(-0.3, Math.min(0.3, -event.deltaY * unit * 0.01)));
      changeZoom(value => value * factor, event);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" && event.key !== " ") return;
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target !== viewport) {
        if (!viewport.matches(":hover")) return;
        // A click on + or a frame leaves that button focused. Arm panning without
        // cancelling its keyboard activation: only an actual drag moves focus.
        if (event.target instanceof HTMLButtonElement && viewport.closest(".document-pdf-viewer")?.contains(event.target)) {
          viewport.dataset.hand = "true";
          return;
        }
        if (event.target instanceof Element && event.target.closest(
          "button, a[href], input, textarea, select, [role='button'], [contenteditable]:not([contenteditable='false'])",
        )) return;
      }
      event.preventDefault();
      viewport.dataset.hand = "true";
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === "Space" || event.key === " ") releaseHand();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (drag || event.pointerType !== "mouse") return;
      if (event.button !== 1 && !(event.button === 0 && viewport.dataset.hand)) return;
      event.preventDefault();
      viewport.focus({ preventScroll: true });
      drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        left: viewport.scrollLeft, top: viewport.scrollTop };
      viewport.setPointerCapture(event.pointerId);
      viewport.dataset.dragging = "true";
    };
    const onPointerMove = (event: PointerEvent) => {
      if (!drag || drag.pointerId !== event.pointerId) return;
      viewport.scrollLeft = drag.left - (event.clientX - drag.x);
      viewport.scrollTop = drag.top - (event.clientY - drag.y);
    };
    const onPointerEnd = (event: PointerEvent) => {
      if (drag?.pointerId === event.pointerId) stopDrag();
    };

    const controller = new AbortController();
    const { signal } = controller;
    viewport.addEventListener("wheel", onWheel, { passive: false, signal });
    viewport.addEventListener("pointerdown", onPointerDown, { signal });
    viewport.addEventListener("pointermove", onPointerMove, { signal });
    viewport.addEventListener("pointerup", onPointerEnd, { signal });
    viewport.addEventListener("pointercancel", onPointerEnd, { signal });
    viewport.addEventListener("lostpointercapture", onPointerEnd, { signal });
    window.addEventListener("keydown", onKeyDown, { signal });
    window.addEventListener("keyup", onKeyUp, { signal });
    window.addEventListener("blur", releaseHand, { signal });
    return () => {
      controller.abort();
      releaseHand();
    };
  }, [ready, changeZoom]);

  return (
    <div className="document-pdf-viewer">
      <div className="document-pdf-toolbar">
        <div>
          <button
            className="document-desk-icon"
            disabled={!pdf || page <= 1}
            aria-label="Page PDF précédente"
            onClick={() => setPage((prior) => prior - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <span>
            {page} / {pdf?.numPages ?? "…"}
          </span>
          <button
            className="document-desk-icon"
            disabled={!pdf || page >= pdf.numPages}
            aria-label="Page PDF suivante"
            onClick={() => setPage((prior) => prior + 1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
        <span className="document-pdf-hint" aria-hidden="true">Espace + glisser pour déplacer · Ctrl ou ⌘ + molette pour zoomer</span>
        <div>
          <button
            className="document-desk-icon"
            disabled={!pdf || zoom <= MIN_ZOOM}
            aria-label="Réduire le PDF"
            onClick={() => changeZoom(prior => prior - 0.25)}
          >
            <Minus size={14} />
          </button>
          <button
            className="document-desk-text"
            onClick={() => changeZoom(() => 1)}
            title="Ajuster à la largeur"
          >
            {Math.round(zoom * 100)} %
          </button>
          <button
            className="document-desk-icon"
            disabled={!pdf || zoom >= MAX_ZOOM}
            aria-label="Agrandir le PDF"
            onClick={() => changeZoom(prior => prior + 0.25)}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>
      {scales && ready && paintedPage && pdf && <PlanZoneEditor key={page + "/" + scales.updatedAt}
        source={scales} canvas={canvas} pdf={pdf} page={paintedPage} />}
      <span className="sr-only" id={instructionsId}>Défilez pour déplacer le PDF ou faites-le glisser avec Espace ou le bouton central. Pincez ou utilisez Ctrl ou Commande avec la molette pour zoomer.</span>
      <div className="document-pdf-pages" ref={container} tabIndex={ready ? 0 : -1} role="region" aria-label="Aperçu PDF"
        aria-describedby={instructionsId}>
        {!ready && !error && (
          <div className="document-pdf-loading" role="status">
            <LoaderCircle size={22} className="animate-spin" />
            <span>Affichage du PDF…</span>
          </div>
        )}
        {error && (
          <p className="document-preview-empty" role="alert">
            {error}
          </p>
        )}
        <div className="document-pdf-sheet" style={{ width: currentPage ? currentPage.size.width * scale : 0 }}>
        <canvas
          ref={canvas}
          role="img"
          aria-label={`${name} — page ${page}`}
          style={{ visibility: ready ? "visible" : "hidden",
            width: currentPage ? currentPage.size.width * scale : 0,
            height: currentPage ? currentPage.size.height * scale : 0 }}
        />
        </div>
      </div>
    </div>
  );
}
