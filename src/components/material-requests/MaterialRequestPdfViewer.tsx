"use client";

import { PdfDetailLayer, pdfZoomStep } from "@/components/plan-traces/PdfDetailLayer";
import { pdfBaseCanvasPixels, pdfCanvasPixels, pdfCanvasScale, PLAN_MAX_ZOOM } from "@/lib/takeoff/pdf-page-geometry";
import { usePlanNavigation, planViewportClass } from "@/components/plan-traces/PlanNavigation";

import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Download, LoaderCircle, Minus, Plus } from "lucide-react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";

import { Button } from "@/components/ui/button";

/** One source per private object URL, owned by OriginalFile. Each canvas still has its own page, zoom and render. */
export function createOriginalPdfSource(url: string) {
  let shared: {
    task: PDFDocumentLoadingTask;
    readers: Map<symbol, PDFPageProxy | undefined>;
  } | undefined;
  return function acquire(pdfjs: typeof import("pdfjs-dist")) {
    if (!shared) {
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
      const assetRoot = new URL("/assets/pdfjs/", window.location.origin).href;
      const task = pdfjs.getDocument({
        url,
        useSystemFonts: true,
        cMapUrl: `${assetRoot}cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${assetRoot}standard_fonts/`,
        wasmUrl: `${assetRoot}wasm/`,
        iccUrl: `${assetRoot}iccs/`,
      });
      shared = { task, readers: new Map() };
    }
    const entry = shared;
    const id = Symbol();
    entry.readers.set(id, undefined);

    // Keep a page while either canvas is using it. In particular a long scanned PDF must
    // not retain every bitmap visited in the enlarged view for the life of the editor.
    function show(page?: PDFPageProxy) {
      if (!entry.readers.has(id)) return;
      const previous = entry.readers.get(id);
      if (previous === page) return;
      entry.readers.set(id, page);
      if (previous && ![...entry.readers.values()].includes(previous)) previous.cleanup();
    }
    function invalidate() {
      if (shared === entry) shared = undefined;
    }
    return {
      promise: entry.task.promise,
      show,
      invalidate,
      release() {
        show();
        if (entry.readers.delete(id) && entry.readers.size === 0) {
          invalidate();
          void entry.task.destroy().catch(() => undefined);
        }
      },
    };
  };
}

/**
 * Renders an untrusted PDF original onto a canvas via pdfjs-dist so that the PDF never runs inside the
 * application's origin (the download route keeps `Content-Disposition: attachment`).
 */
export function MaterialRequestPdfViewer({
  acquire,
  name,
  downloadUrl,
  className,
}: Readonly<{
  acquire: ReturnType<typeof createOriginalPdfSource>;
  name: string;
  downloadUrl: string;
  className?: string;
}>) {
  const [opened, setOpened] = useState<{
    pdf: PDFDocumentProxy;
    reader: ReturnType<typeof acquire>;
  } | null>(null);
  const pdf = opened?.pdf;
  const [page, setPage] = useState(1);
  const [painted, setPainted] = useState<{ source: PDFPageProxy; scale: number; zoom: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const navigation = usePlanNavigation({
    frame: container, sheet: canvas, zoom, setZoom, renderedZoom: painted?.zoom ?? 0, max: PLAN_MAX_ZOOM, disabled: !pdf || !!error,
  });

  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth || 320);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    let reader: ReturnType<typeof acquire> | undefined;
    setOpened(null);
    setPainted(null);
    setPage(1);
    setZoom(1);
    setLoading(true);
    setError(null);
    void import("pdfjs-dist")
      .then(async (pdfjs) => {
        if (!active) return;
        reader = acquire(pdfjs);
        const document = await reader.promise;
        if (active) setOpened({ pdf: document, reader });
      })
      .catch(() => {
        // A failed load must not poison the next opening. Cleanup can also release this reader.
        reader?.invalidate();
        reader?.release();
        if (active) {
          setError("Impossible d’afficher ce PDF ici. Vous pouvez le télécharger pour le consulter.");
          setLoading(false);
        }
      });
    return () => {
      active = false;
      reader?.release();
    };
  }, [acquire]);

  useEffect(() => {
    if (!opened || !width || !canvas.current) return;
    const element = canvas.current;
    let active = true;
    let render: RenderTask | undefined;
    setLoading(true);
    setError(null);
    void opened.pdf.getPage(page)
      .then(async (source) => {
        if (!active) return;
        opened.reader.show(source);
        const base = source.getViewport({ scale: 1 });
        const budget = pdfBaseCanvasPixels();
        const scale = Math.max(0.05, (width - 32) / base.width) * zoom;
        const backing = pdfCanvasScale(base, scale, window.devicePixelRatio, budget);
        const pixels = pdfCanvasPixels(base.width * backing, base.height * backing, budget);
        const viewport = source.getViewport({ scale: backing * pixels.ratio });
        element.width = pixels.width;
        element.height = pixels.height;
        element.style.width = `${base.width * scale}px`;
        element.style.height = `${base.height * scale}px`;
        render = source.render({ canvas: element, viewport });
        await render.promise;
        if (active) { setPainted({ source, scale, zoom }); setLoading(false); }
      })
      .catch(() => {
        // A late getPage rejection is cached too. A cancelled render is expected.
        if (!active && !render) opened.reader.invalidate();
        if (active) {
          // PDF.js can cache a failed getPage. A new opening should start a fresh task,
          // without interrupting the other canvas if it still has a working page.
          opened.reader.invalidate();
          opened.reader.show();
          setError("Cette page du PDF n’a pas pu être affichée.");
          setLoading(false);
        }
      });
    return () => {
      active = false;
      render?.cancel();
    };
  }, [opened, page, zoom, width]);

  return (
    <div className={`flex flex-col overflow-hidden rounded-control border border-border bg-surface-subtle ${className ?? "aspect-square w-full"}`}>
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-2 py-2">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={!pdf || page <= 1}
            aria-label="Page PDF précédente"
            onClick={() => setPage((prior) => prior - 1)}
          >
            <ChevronLeft aria-hidden="true" />
          </Button>
          <span className="text-xs tabular-nums text-muted-foreground">
            {page} / {pdf?.numPages ?? "…"}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={!pdf || page >= pdf.numPages}
            aria-label="Page PDF suivante"
            onClick={() => setPage((prior) => prior + 1)}
          >
            <ChevronRight aria-hidden="true" />
          </Button>
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={!pdf || zoom <= 0.5}
            aria-label="Réduire le PDF"
            onClick={() => navigation.change(pdfZoomStep(zoom, -1) / zoom)}
          >
            <Minus aria-hidden="true" />
          </Button>
          <button
            type="button"
            className="rounded-tag px-1 text-xs tabular-nums text-muted-foreground hover:text-foreground"
            onClick={navigation.reset}
            title="Ajuster à la largeur"
          >
            {Math.round(zoom * 100)} %
          </button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={!pdf || zoom >= PLAN_MAX_ZOOM}
            aria-label="Agrandir le PDF"
            onClick={() => navigation.change(pdfZoomStep(zoom, 1) / zoom)}
          >
            <Plus aria-hidden="true" />
          </Button>
        </div>
      </div>
      <div ref={container} {...navigation.viewport} role="region" aria-label={name}
        className={planViewportClass + " relative min-h-0 flex-1 cursor-grab p-4"}>
        {loading ? (
          <div role="status" className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
            <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
            <span>Affichage du PDF…</span>
          </div>
        ) : null}
        {error ? (
          <div role="alert" className="space-y-2 py-4 text-center text-xs text-danger">
            <p>{error}</p>
            <a
              href={downloadUrl}
              download={name}
              className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-2"
            >
              <Download aria-hidden="true" className="size-3.5" />
              Télécharger le PDF
            </a>
          </div>
        ) : null}
        <div className="relative mx-auto w-max">
        <canvas
          ref={canvas}
          role="img"
          aria-label={`${name} — page ${page}`}
          className="mx-auto block max-w-none bg-paper shadow-xs"
          style={{ visibility: loading || error ? "hidden" : "visible" }}
        />
        <PdfDetailLayer frame={container} sheet={canvas} page={!loading && !error && painted ? painted.source : null} scale={painted?.scale ?? 0} />
        </div>
      </div>
    </div>
  );
}
