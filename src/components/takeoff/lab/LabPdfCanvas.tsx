"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";

import { Spinner } from "@/components/ui/spinner";
import { useWorkspaceFreeArea } from "@/components/workspace";
import { cappedScale, loadLabPdf, renderRegion } from "@/components/takeoff/lab/lab-pdf";
import type { LabPdfView } from "@/components/takeoff/lab/LabPdfToolbar";
import type { NormalizedBox } from "@/lib/takeoff/lab/geometry";
import { cn } from "@/lib/utils";

// Room kept around the page inside the free part of the canvas.
const MARGIN = 12;

type Props = {
  url: string | null;
  page: number;
  /** Zoom and page count, shared with the LabPdfToolbar. */
  view: LabPdfView;
  onDocument?: (pdf: PDFDocumentProxy | null) => void;
  /** Region drawn on the page (crop), shown as a frame. */
  box?: NormalizedBox | null;
  /** When set, dragging draws the crop region instead of panning. */
  cropMode?: boolean;
  onBoxChange?: (box: NormalizedBox | null) => void;
  /** Renders only this region (verdicts: the cropped zone). */
  region?: NormalizedBox | null;
  /** Drawn over the whole rendered page (vectors: an SVG in page points), never with `region`. */
  overlay?: React.ReactNode;
  className?: string;
};

/**
 * The plan of a lab screen, on the whole canvas of its Workspace: pan by dragging, zoom with the wheel or + / −
 * (and the toolbar). « Ajuster » fits the page to the part of the canvas no panel covers, centred there; zoomed
 * or panned, the page runs under the tools.
 */
export function LabPdfCanvas({ url, page, view, onDocument, box = null, cropMode = false, onBoxChange, region = null, overlay, className }: Props) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [rendered, setRendered] = useState({ width: 0, height: 0 });
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [draft, setDraft] = useState<NormalizedBox | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; startX?: number; startY?: number } | null>(null);
  const onDocumentRef = useRef(onDocument);
  onDocumentRef.current = onDocument;
  const free = useWorkspaceFreeArea(viewport);
  const inset = {
    top: (free?.top ?? 0) + MARGIN, right: (free?.right ?? 0) + MARGIN,
    bottom: (free?.bottom ?? 0) + MARGIN, left: (free?.left ?? 0) + MARGIN,
  };
  const room = { width: size.width - inset.left - inset.right, height: size.height - inset.top - inset.bottom };
  const { zoom, setZoom, setFit, setPages, zoomBy } = view;

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!url) {
      setPdf(null);
      setPages(0);
      setStatus("idle");
      onDocumentRef.current?.(null);
      return;
    }
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;
    // The previous document is destroyed below: never render it, nor hand it to the parent.
    setPdf(null);
    setPages(0);
    onDocumentRef.current?.(null);
    setStatus("loading");
    setZoom(null);
    void loadLabPdf(url).then(async (loaded) => {
      task = loaded.task;
      if (!active) {
        void loaded.task.destroy().catch(() => undefined);
        return;
      }
      const document = await loaded.pdf;
      if (!active) return;
      setPdf(document);
      setPages(document.numPages);
      onDocumentRef.current?.(document);
    }).catch(() => {
      if (active) setStatus("error");
    });
    return () => {
      active = false;
      void task?.destroy().catch(() => undefined);
    };
  }, [url, setPages, setZoom]);

  useEffect(() => {
    if (!pdf || !canvas.current || room.width <= 0 || room.height <= 0 || page < 1 || page > pdf.numPages) return;
    let active = true;
    let task: RenderTask | undefined;
    const element = canvas.current;
    setStatus("loading");
    void pdf.getPage(page).then(async (source) => {
      if (!active) return;
      const base = source.getViewport({ scale: 1 });
      const shown = region ?? { x: 0, y: 0, width: 1, height: 1 };
      const regionWidth = base.width * shown.width;
      const regionHeight = base.height * shown.height;
      const fit = Math.max(0.02, Math.min(room.width / regionWidth, room.height / regionHeight));
      setFit(fit);
      const cssScale = zoom ?? fit;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      const renderScale = cappedScale(regionWidth, regionHeight, cssScale * ratio);
      task = renderRegion(source, element, renderScale, region);
      element.style.width = `${regionWidth * cssScale}px`;
      element.style.height = `${regionHeight * cssScale}px`;
      await task.promise;
      if (active) {
        setRendered({ width: regionWidth * cssScale, height: regionHeight * cssScale });
        setStatus("ready");
      }
    }).catch((error: { name?: string }) => {
      if (active && error?.name !== "RenderingCancelledException") setStatus("error");
    });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [pdf, page, zoom, room.width, room.height, region, setFit]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    // Wheel zooms the plan (a non-passive listener: the canvas itself must not scroll).
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [zoomBy]);

  const relative = (event: React.PointerEvent) => {
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return null;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  };

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || !viewport.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const point = cropMode ? relative(event) : null;
    drag.current = { x: event.clientX, y: event.clientY, left: viewport.current.scrollLeft, top: viewport.current.scrollTop,
      startX: point?.x, startY: point?.y };
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || !viewport.current) return;
    if (cropMode && start.startX !== undefined && start.startY !== undefined) {
      const point = relative(event);
      if (!point) return;
      setDraft({ x: Math.min(start.startX, point.x), y: Math.min(start.startY, point.y),
        width: Math.abs(point.x - start.startX), height: Math.abs(point.y - start.startY) });
      return;
    }
    viewport.current.scrollLeft = start.left - (event.clientX - start.x);
    viewport.current.scrollTop = start.top - (event.clientY - start.y);
  }

  function onPointerUp() {
    drag.current = null;
    if (draft) {
      if (draft.width > 0.01 && draft.height > 0.01) onBoxChange?.(draft);
      setDraft(null);
    }
  }

  const frame = draft ?? (region ? null : box);
  // Messages sit in the free part of the canvas, where the page would be.
  const freeStyle = { top: inset.top, right: inset.right, bottom: inset.bottom, left: inset.left };
  return (
    // A group, not a region: the Workspace's canvas already names the plan as a region (the screen's canvasLabel); the
    // group is its view, which the keys pan and zoom.
    <div ref={viewport} role="group" aria-label="Vue du plan" aria-keyshortcuts="+ -" tabIndex={0}
      className={cn("relative size-full overflow-auto overscroll-contain focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
        cropMode ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing", className)}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
      onKeyDown={(event) => {
        if (event.key === "+" || event.key === "=") zoomBy(1.25);
        if (event.key === "-") zoomBy(0.8);
      }}>
      <div className="box-border flex min-h-full min-w-full items-center justify-center"
        style={{ paddingTop: inset.top, paddingRight: inset.right, paddingBottom: inset.bottom, paddingLeft: inset.left,
          width: rendered.width ? rendered.width + inset.left + inset.right : undefined }}>
        <div className="relative border border-border bg-paper shadow-xs">
          <canvas ref={canvas} className="block" aria-hidden="true" />
          {overlay && !region && rendered.width > 0 && status !== "error" ? (
            <div className="pointer-events-none absolute inset-0">{overlay}</div>
          ) : null}
          {frame && status === "ready" ? (
            <div className="pointer-events-none absolute border-2 border-brand-blue bg-brand-blue/10"
              style={{ left: `${frame.x * 100}%`, top: `${frame.y * 100}%`, width: `${frame.width * 100}%`, height: `${frame.height * 100}%` }} />
          ) : null}
        </div>
      </div>
      {status === "loading" ? (
        <div className="pointer-events-none absolute flex items-center justify-center" style={freeStyle}><Spinner aria-label="Chargement du plan" /></div>
      ) : null}
      {status === "error" ? (
        <div className="pointer-events-none absolute flex items-start justify-center" style={freeStyle}>
          <p role="alert" className="rounded-control border border-danger-border bg-danger-subtle px-4 py-2 text-xs text-danger shadow-md">
            Le plan n’a pas pu être affiché.
          </p>
        </div>
      ) : null}
      {!url ? (
        <p className="absolute flex items-center justify-center text-xs text-muted-foreground" style={freeStyle}>Choisissez un document.</p>
      ) : null}
    </div>
  );
}
