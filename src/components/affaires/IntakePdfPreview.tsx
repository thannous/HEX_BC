"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { usePlanNavigation, planViewportClass } from "@/components/plan-traces/PlanNavigation";
import {
  ChevronLeft,
  ChevronRight,
  Hand,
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

/** Canvas rendering also works in browsers that do not provide a native PDF plugin. */
export function IntakePdfPreview({ url, name, target, onQuoteCover, scales }: { scales?: PlanScaleSource; url: string; name: string; target?: { page: number }; onQuoteCover?: () => void }) {
  const instructionsId = useId();
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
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

  const navigation = usePlanNavigation({
    frame: container, sheet: canvas, zoom, setZoom, min: MIN_ZOOM, max: MAX_ZOOM, disabled: !ready,
  });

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
    setZoom(1);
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
      setZoom(1);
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
          <Button type="button" size="icon-xs" variant="ghost" aria-label="Déplacer le PDF"
            title="Déplacer le PDF · Espace + glisser" aria-pressed={navigation.hand}
            className="aria-pressed:bg-primary aria-pressed:text-primary-foreground" disabled={!ready}
            onClick={() => navigation.setHand(!navigation.hand)}><Hand /></Button>
          <button
            className="document-desk-icon"
            disabled={!pdf || zoom <= MIN_ZOOM}
            aria-label="Réduire le PDF"
            onClick={() => setZoom(value => Math.max(MIN_ZOOM, value - 0.25))}
          >
            <Minus size={14} />
          </button>
          <button
            className="document-desk-text"
            onClick={navigation.reset}
            title="Ajuster à la largeur"
          >
            {Math.round(zoom * 100)} %
          </button>
          <button
            className="document-desk-icon"
            disabled={!pdf || zoom >= MAX_ZOOM}
            aria-label="Agrandir le PDF"
            onClick={() => setZoom(value => Math.min(MAX_ZOOM, value + 0.25))}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>
      {scales && ready && paintedPage && pdf && <PlanZoneEditor key={page + "/" + scales.updatedAt}
        source={scales} canvas={canvas} pdf={pdf} page={paintedPage} />}
      <span className="sr-only" id={instructionsId}>Glissez pour déplacer le PDF. Sur un repère, maintenez Espace ou le bouton central. Pincez ou utilisez Ctrl ou Commande avec la molette pour zoomer.</span>
      <div {...navigation.viewport} className={planViewportClass + " document-pdf-pages"} ref={container} tabIndex={ready ? 0 : -1} role="region" aria-label="Aperçu PDF"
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
