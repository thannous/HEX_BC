"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { ChevronLeft, ChevronRight, Hand, Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { usePlanNavigation, planViewportClass } from "@/components/plan-traces/PlanNavigation";
import { PdfDetailLayer, pdfZoomStep } from "@/components/plan-traces/PdfDetailLayer";
import { openPlanPdf } from "@/lib/takeoff/plan-pdf-client";
import { pdfBaseCanvasPixels, pdfCanvasPixels, pdfCanvasScale, PLAN_MAX_ZOOM } from "@/lib/takeoff/pdf-page-geometry";

const gap = 12;
const padding = 16;

// Only nearby pages own a canvas. Keep the dimensions of pages already visited
// so that scrolling back through a mix of portrait and landscape pages is stable.
function Sheet({ pdf, number, name, width, frame, measure }: {
  pdf: PDFDocumentProxy; number: number; name: string; width: number;
  frame: RefObject<HTMLDivElement | null>; measure: (page: number, ratio: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [source, setSource] = useState<PDFPageProxy>();
  const [painted, setPainted] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    let page: PDFPageProxy | undefined;
    void pdf.getPage(number).then(p => {
      if (!active) return;
      page = p;
      const size = p.getViewport({ scale: 1 });
      measure(number, size.height / size.width);
      setSource(p);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; page?.cleanup(); };
  }, [pdf, number, measure]);

  const size = source?.getViewport({ scale: 1 });
  const scale = size ? width / size.width : 0;
  const budget = pdfBaseCanvasPixels();
  const backing = size ? pdfCanvasScale(size, scale, window.devicePixelRatio, budget) : 0;
  useEffect(() => {
    const element = canvas.current;
    if (!source || !element || !backing) return;
    let active = true;
    let task: RenderTask | undefined;
    async function draw(page: PDFPageProxy, output: HTMLCanvasElement) {
      const bitmap = document.createElement("canvas");
      try {
        const view = page.getViewport({ scale: backing });
        const pixels = pdfCanvasPixels(view.width, view.height, budget);
        bitmap.width = pixels.width;
        bitmap.height = pixels.height;
        task = page.render({ canvas: bitmap, viewport: page.getViewport({ scale: backing * pixels.ratio }) });
        await task.promise;
        if (!active) return;
        const context = output.getContext("2d");
        if (!context) throw new Error();
        output.width = bitmap.width;
        output.height = bitmap.height;
        context.drawImage(bitmap, 0, 0);
        setPainted(true);
        setFailed(false);
      } catch { if (active) setFailed(true); }
      finally { bitmap.width = bitmap.height = 0; }
    }
    // Scale the last bitmap immediately while the wheel is moving.
    const timer = window.setTimeout(() => void draw(source, element), element.width ? 120 : 0);
    return () => { active = false; window.clearTimeout(timer); task?.cancel(); };
  }, [source, backing, budget]);

  return <>
    {failed ? <p role="alert">Impossible d&apos;afficher la page {number}.</p> :
      !painted && <p className="absolute left-4 top-4 text-muted-foreground">Lecture de la page {number}…</p>}
    <canvas ref={canvas} role="img" aria-label={name + " - page " + number} width={0} height={0}
      className="block h-full w-full" style={{ visibility: painted ? "visible" : "hidden" }} />
    {painted && <PdfDetailLayer frame={frame} sheet={canvas} page={source ?? null} scale={scale} />}
  </>;
}

export default function ContinuousPdfPreview({ url, name }: { url: string; name: string }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    const task = openPlanPdf(url);
    void task.then(reader => reader.promise).then(doc => {
      if (active) setPdf(doc);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; void task.then(reader => reader.destroy()).catch(() => undefined); };
  }, [url]);
  if (failed) return <p role="alert">Impossible d&apos;afficher ce PDF. Vous pouvez télécharger l&apos;original.</p>;
  return pdf ? <Pages pdf={pdf} name={name} /> : <p role="status">Ouverture du PDF…</p>;
}

function Pages({ pdf, name }: { pdf: PDFDocumentProxy; name: string }) {
  const frame = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  const [ratios, setRatios] = useState<Record<number, number>>({});
  const [page, setPage] = useState(1);
  const measure = useCallback((n: number, ratio: number) => {
    if (Number.isFinite(ratio) && ratio > 0)
      setRatios(prev => prev[n] === ratio ? prev : { ...prev, [n]: ratio });
  }, []);
  useLayoutEffect(() => {
    const el = frame.current!;
    const update = () => setViewport({ width: el.clientWidth, height: el.clientHeight });
    update();
    const resize = new ResizeObserver(update);
    resize.observe(el);
    return () => resize.disconnect();
  }, []);
  const width = Math.max(1, viewport.width - 2 * padding) * zoom;
  const offsets = useMemo(() => {
    const tops = [0];
    for (let n = 1; n <= pdf.numPages; n++)
      tops.push(tops[n - 1] + width * (ratios[n] ?? Math.SQRT2) + gap);
    return tops;
  }, [pdf, ratios, width]);

  // Fullscreen resizes the panel in place. Keep the same point on the current
  // page, even if the browser clamps scrollTop as it shrinks the document.
  // Pointer zoom has its own anchor in usePlanNavigation.
  const previous = useRef({ width, offsets, page, zoom, height: viewport.height });
  const position = useRef({ top: 0, byArrow: false });
  useLayoutEffect(() => {
    const old = previous.current;
    const el = frame.current!;
    if (old.page === page && old.zoom === zoom && old.height > 0) {
      if (old.width !== width || old.height !== viewport.height) {
        const centre = position.current.top + old.height / 2 - padding - old.offsets[page - 1];
        el.scrollTop = position.current.top < 1 ? 0
          : offsets[page - 1] + centre * width / old.width + padding - viewport.height / 2;
      } else if (old.offsets !== offsets) {
        // The browser may already have clamped the offset for a shorter page.
        el.scrollTop = position.current.top + offsets[page - 1] - old.offsets[page - 1];
      }
    }
    previous.current = { width, offsets, page, zoom, height: viewport.height };
  }, [offsets, width, page, zoom, viewport.height]);
  const nav = usePlanNavigation({ frame, sheet, zoom, setZoom, max: PLAN_MAX_ZOOM });
  const trackPage = useCallback(() => {
    const el = frame.current!;
    // Several short pages can share the same scroll limit. Keep the explicit
    // selection until the user actually moves away from that position.
    if (position.current.byArrow && position.current.top === el.scrollTop) return;
    position.current = { top: el.scrollTop, byArrow: false };
    const y = el.scrollTop + el.clientHeight / 2 - padding;
    let low = 1, high = pdf.numPages;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (offsets[middle] > y) high = middle;
      else low = middle + 1;
    }
    setPage(el.scrollTop < 1 ? 1 : el.scrollTop + el.clientHeight >= el.scrollHeight - 1 ? pdf.numPages : low);
  }, [offsets, pdf]);
  useLayoutEffect(trackPage, [trackPage, viewport.height]);
  function go(n: number) {
    // A short landscape page aligned at the top might leave the next page
    // under the centre of the viewport, immediately advancing the counter.
    const el = frame.current!;
    const height = offsets[n] - offsets[n - 1] - gap;
    el.scrollTop = offsets[n - 1] - Math.max(0, (el.clientHeight - 2 * padding - height) / 2);
    position.current = { top: el.scrollTop, byArrow: true };
    setPage(n);
  }
  function fitWidth() {
    nav.change(1 / zoom);
  }
  // Include both neighbours before a boundary crosses the middle of the viewport.
  let first = page, last = page;
  while (first > 1 && offsets[page - 1] - offsets[first - 1] < viewport.height) first--;
  while (last < pdf.numPages && offsets[last] - offsets[page] < viewport.height) last++;

  return <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
    <div className="flex flex-wrap items-center justify-between gap-2 border-y border-border bg-surface-subtle px-2 py-1">
      <div className="flex items-center gap-1">
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Page PDF précédente" disabled={page === 1}
          onClick={() => go(page - 1)}><ChevronLeft /></Button>
        <span className="text-xs tabular-nums" aria-live="polite">{page} / {pdf.numPages}</span>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Page PDF suivante" disabled={page === pdf.numPages}
          onClick={() => go(page + 1)}><ChevronRight /></Button>
      </div>
      <span className="hidden text-xs text-muted-foreground @min-[720px]:block">Molette pour défiler - Ctrl ou ⌘ + molette pour zoomer</span>
      <div className="flex items-center gap-1">
        <Button type="button" size="icon-sm" variant="ghost" aria-pressed={nav.hand} aria-label="Déplacer le PDF"
          title="Déplacer le PDF - Espace + glisser" onClick={() => nav.setHand(!nav.hand)}><Hand /></Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Réduire le PDF" disabled={zoom <= nav.min}
          onClick={() => nav.change(pdfZoomStep(zoom, -1) / zoom)}><Minus /></Button>
        <Button type="button" size="xs" variant="ghost" className="min-w-12 tabular-nums" title="Ajuster à la largeur"
          onClick={fitWidth}>{Math.round(zoom * 100)} %</Button>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Agrandir le PDF" disabled={zoom >= nav.max}
          onClick={() => nav.change(pdfZoomStep(zoom, 1) / zoom)}><Plus /></Button>
      </div>
    </div>
    <div ref={frame} {...nav.viewport} role="region" aria-label="Aperçu PDF" onScroll={trackPage}
      className={planViewportClass + " min-h-0 flex-1 bg-[var(--slate-200)] [overflow-anchor:none] [scrollbar-gutter:stable]"}
      onKeyDownCapture={event => {
        // The single-sheet shortcut also scrolls to the top of the document.
        if (event.key !== "0" || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented) return;
        event.preventDefault();
        fitWidth();
      }}
      style={{ padding }}>
      <div className="relative mx-auto" style={{ width, height: offsets[pdf.numPages] - gap }}>
        {viewport.width > 0 && Array.from({ length: last - first + 1 }, (_, i) => {
          const n = first + i;
          return <div key={n} ref={n === page ? sheet : null} className="absolute w-full overflow-hidden bg-paper shadow-md"
            style={{ top: offsets[n - 1], height: offsets[n] - offsets[n - 1] - gap }}>
            <Sheet frame={frame} pdf={pdf} number={n} width={width} measure={measure} name={name} />
          </div>;
        })}
      </div>
    </div>
  </div>;
}
