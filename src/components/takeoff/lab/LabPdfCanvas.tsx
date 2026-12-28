"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, RenderTask } from "pdfjs-dist";

import { usePlanNavigation, planViewportClass } from "@/components/plan-traces/PlanNavigation";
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
 * The plan of a lab screen, on the whole canvas of its Workspace: pan by dragging, zoom with Ctrl/Cmd + wheel or + / −
 * (and the toolbar). « Ajuster » fits the page to the part of the canvas no panel covers, centred there; zoomed
 * or panned, the page runs under the tools.
 */
export function LabPdfCanvas({ url, page, view, onDocument, box = null, cropMode = false, onBoxChange, region = null, overlay, className }: Props) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [rendered, setRendered] = useState({ width: 0, height: 0, scale: 0 });
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [draft, setDraft] = useState<NormalizedBox | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const onDocumentRef = useRef(onDocument);
  onDocumentRef.current = onDocument;
  const free = useWorkspaceFreeArea(viewport);
  const inset = {
    top: (free?.top ?? 0) + MARGIN, right: (free?.right ?? 0) + MARGIN,
    bottom: (free?.bottom ?? 0) + MARGIN, left: (free?.left ?? 0) + MARGIN,
  };
  const room = { width: size.width - inset.left - inset.right, height: size.height - inset.top - inset.bottom };
  const { zoom, setZoom, setFit, setPages } = view;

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
        setRendered({ scale: cssScale, width: regionWidth * cssScale, height: regionHeight * cssScale });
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

  const navigation = usePlanNavigation({
    frame: viewport, sheet: canvas, zoom: zoom ?? view.fit, renderedZoom: rendered.scale,
    setZoom: value => setZoom(value === view.fit ? null : value),
    fit: view.fit, min: 0.02, dragTool: cropMode,
    cancelTool: () => { drag.current = null; setDraft(null); },
  });

  const relative = (event: React.PointerEvent) => {
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return null;
    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  };

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!cropMode || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = relative(event);
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!cropMode || !start) return;
    const point = relative(event);
    if (!point) return;
    setDraft({ x: Math.min(start.x, point.x), y: Math.min(start.y, point.y),
      width: Math.abs(point.x - start.x), height: Math.abs(point.y - start.y) });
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
    <div ref={viewport} role="group" aria-label="Vue du plan" aria-keyshortcuts="+ - 0" {...navigation.viewport}
      className={cn("relative size-full", planViewportClass,
        cropMode ? "cursor-crosshair" : "cursor-grab active:cursor-grabbing", className)}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={() => { drag.current = null; setDraft(null); }}>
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
            Le plan n&apos;a pas pu être affiché.
          </p>
        </div>
      ) : null}
      {!url ? (
        <p className="absolute flex items-center justify-center text-xs text-muted-foreground" style={freeStyle}>Choisissez un document.</p>
      ) : null}
    </div>
  );
}
