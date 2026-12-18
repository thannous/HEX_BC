"use client";

import { useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from "react";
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
import { PdfDetailLayer, pdfZoomStep } from "@/components/plan-traces/PdfDetailLayer";
import { pdfBaseCanvasPixels, PLAN_MAX_ZOOM, pdfCanvasPixels, pdfCanvasScale, type PdfPageSize } from "@/lib/takeoff/pdf-page-geometry";
import { hasCommercialQuoteCover } from "@/lib/affaires/intake-commercial-quote";

import dynamic from "next/dynamic";
import type { PlanScaleSource, ZonePresentation } from "./PlanZoneEditor";
import "./AffaireDocumentDesk.css";

const PlanZoneEditor = dynamic(() => import("./PlanZoneEditor"), { ssr: false });
const MIN_ZOOM = 0.5;
const MAX_ZOOM = PLAN_MAX_ZOOM;
type Point = { x: number; y: number };
export type IntakePdfView = { page: number; zoom: number; centre: Point | null; zones?: ZonePresentation };
export type IntakePdfReader = { snapshot(): IntakePdfView };

function centreOf(frame: HTMLElement, sheet: HTMLElement) {
  const window = frame.getBoundingClientRect();
  const rect = sheet.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return {
    x: clamp((window.left + frame.clientWidth / 2 - rect.left) / rect.width),
    y: clamp((window.top + frame.clientHeight / 2 - rect.top) / rect.height),
  };
}

function visibleZoneCentre(frame: HTMLElement): Point | undefined {
  const zone = frame.querySelector(".plan-zone-box[data-active=true]");
  if (!zone) return undefined;
  const clip = frame.getBoundingClientRect();
  const rect = zone.getBoundingClientRect();
  const left = Math.max(clip.left, rect.left), right = Math.min(clip.right, rect.right);
  const top = Math.max(clip.top, rect.top), bottom = Math.min(clip.bottom, rect.bottom);
  return right > left && bottom > top ? { x: (left + right) / 2, y: (top + bottom) / 2 } : undefined;
}

// Two-sheet drawings sometimes start with an A4 title page. Never override a
// requested page, a restored view, or the opening page of a normal document.
export async function drawingOpeningPage(pdf: Pick<PDFDocumentProxy, "numPages" | "getPage">) {
  if (pdf.numPages !== 2) return 1;
  try {
    const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
    if (first.width >= first.height || first.width > 620 || first.height > 860) return 1;
    const second = (await pdf.getPage(2)).getViewport({ scale: 1 });
    return second.width > second.height && second.width >= 1100 && second.height >= 780 ? 2 : 1;
  } catch {
    return 1;
  }
}

type ReaderProps = {
  preferDrawing?: boolean;
  scales?: PlanScaleSource; url: string; name: string; target?: { page: number }; onQuoteCover?: () => void;
  initialView?: IntakePdfView; ref?: Ref<IntakePdfReader>;
  busy?: boolean; onBusy?: (busy: boolean) => void;
};

/** Canvas rendering also works in browsers that do not provide a native PDF plugin. */
export function IntakePdfPreview(props: ReaderProps) {
  return <PdfReader key={props.url} {...props} />;
}

function PdfReader({ url, name, preferDrawing, target, onQuoteCover, scales, initialView, ref, busy, onBusy }: ReaderProps) {
  const instructionsId = useId();
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(initialView?.page ?? target?.page ?? 1);
  const [zoom, setZoom] = useState(initialView?.zoom ?? 1);
  const [width, setWidth] = useState(0);
  const [loadedPage, setLoadedPage] = useState<{
    pdf: PDFDocumentProxy; number: number; source: PDFPageProxy; size: PdfPageSize;
  } | null>(null);
  const [paintedPage, setPaintedPage] = useState<PDFPageProxy | null>(null);
  const [error, setError] = useState("");
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const displayedPage = useRef<PDFPageProxy | null>(null);
  const previousTarget = useRef(target);
  const startOnDrawing = useRef(preferDrawing && !target && !initialView);
  const restore = useRef(initialView);
  const selectedZone = useRef(initialView?.zones);
  const [zoneTransfer, setZoneTransfer] = useState(initialView?.zones);
  const [zonesReady, setZonesReady] = useState(false);
  const updateZone = useCallback((state: ZonePresentation) => {
    selectedZone.current = state;
    setZoneTransfer(undefined);
    setZonesReady(true);
  }, []);
  const currentPage = loadedPage && loadedPage.pdf === pdf && loadedPage.number === page ? loadedPage : null;
  const scale = currentPage && width > 0 ? Math.max(0.05, (width - 32) / currentPage.size.width) * zoom : 0;
  const ready = currentPage !== null && paintedPage === currentPage.source && !error;

  // Reuse the displayed PDF for older proposals. No second request or persisted change.
  useEffect(() => {
    if (!onQuoteCover || page !== 1 || !ready || !paintedPage?.streamTextContent || paintedPage.destroyed) return;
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
  useImperativeHandle(ref, () => ({
    snapshot: () => ({
      page, zoom, zones: selectedZone.current,
      centre: ready && container.current && canvas.current
        ? centreOf(container.current, canvas.current) : restore.current?.centre ?? null,
    }),
  }), [page, zoom, ready]);
  useLayoutEffect(() => {
    const saved = restore.current;
    const frame = container.current;
    const sheet = canvas.current;
    if (!saved || !ready || !frame || !sheet || (scales && saved.zones && !zonesReady)) return;
    restore.current = undefined;
    if (!saved.centre || saved.page !== page) return;
    const rect = sheet.getBoundingClientRect();
    const box = frame.getBoundingClientRect();
    frame.scrollLeft += rect.left + rect.width * saved.centre.x - box.left - frame.clientWidth / 2;
    frame.scrollTop += rect.top + rect.height * saved.centre.y - box.top - frame.clientHeight / 2;
  }, [ready, page, width, scales, zonesReady]);

  function showPage(number: number) {
    if (number === page) return;
    selectedZone.current = undefined;
    setZoneTransfer(undefined);
    setZonesReady(false);
    restore.current = undefined;
    if (container.current) container.current.scrollTop = container.current.scrollLeft = 0;
    setPage(number);
  }
  function zoomStep(step: number) {
    const point = container.current ? visibleZoneCentre(container.current) : undefined;
    navigation.change(pdfZoomStep(zoom, step) / zoom, point);
  }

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
        const opening = active && startOnDrawing.current ? await drawingOpeningPage(document) : 1;
        if (active) {
          setPage(number => Math.min(document.numPages, Math.max(number, opening)));
          startOnDrawing.current = false;
          setPdf(document);
        }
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
    if (!pdf || pdf.loadingTask.destroyed || target === previousTarget.current) return;
    previousTarget.current = target;
    if (target && target.page >= 1 && target.page <= pdf.numPages) {
      restore.current = undefined;
      selectedZone.current = undefined;
      setZoneTransfer(undefined);
      setZonesReady(false);
      if (container.current) container.current.scrollTop = container.current.scrollLeft = 0;
      setPage(target.page);
      setZoom(1);
    }
  }, [pdf, target]);
  useEffect(() => {
    // Activity restores the old React state before the new PDF.js task resolves.
    // The previous task lost its transport when the dossier was hidden.
    if (!pdf || pdf.loadingTask.destroyed) return;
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

  const budget = pdfBaseCanvasPixels();
  const backing = currentPage ? pdfCanvasScale(currentPage.size, scale, window.devicePixelRatio, budget) : 0;
  useEffect(() => {
    const element = canvas.current;
    if (!currentPage || currentPage.pdf.loadingTask.destroyed || !(backing > 0) || !element) return;
    const { source } = currentPage;
    const alreadyPainted = displayedPage.current === source;
    let active = true;
    let task: RenderTask | undefined;
    const paint = async () => {
      // Keep the last complete bitmap visible at the new CSS size while PDF.js redraws it.
      const target = element.ownerDocument.createElement("canvas");
      try {
        let viewport = source.getViewport({ scale: backing });
        const pixels = pdfCanvasPixels(viewport.width, viewport.height, budget);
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
  }, [currentPage, backing, budget]);

  return (
    <div className="document-pdf-viewer">
      <div className="document-pdf-toolbar">
        <div>
          <button
            className="document-desk-icon"
            disabled={busy || !pdf || page <= 1}
            aria-label="Page PDF précédente"
            onClick={() => showPage(page - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <span>
            {page} / {pdf?.numPages ?? "…"}
          </span>
          <button
            className="document-desk-icon"
            disabled={busy || !pdf || page >= pdf.numPages}
            aria-label="Page PDF suivante"
            onClick={() => showPage(page + 1)}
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
            disabled={!ready || zoom <= MIN_ZOOM}
            aria-label="Réduire le PDF"
            onClick={() => zoomStep(-1)}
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
            disabled={!ready || zoom >= MAX_ZOOM}
            aria-label="Agrandir le PDF"
            onClick={() => zoomStep(1)}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>
      {scales && ready && paintedPage && pdf && <PlanZoneEditor key={page + "/" + scales.updatedAt}
        source={scales} canvas={canvas} pdf={pdf} page={paintedPage}
        initialPresentation={initialView?.page === page ? zoneTransfer : undefined}
        onPresentation={updateZone} onSaving={onBusy} />}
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
        <PdfDetailLayer frame={container} sheet={canvas} page={ready ? paintedPage : null} scale={scale} />
        </div>
      </div>
    </div>
  );
}
