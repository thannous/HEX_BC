"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import type { PDFPageProxy, RenderTask } from "pdfjs-dist";
import { PdfDetailTiles } from "@/components/takeoff/review/pdf-detail-tiles";
import { preparePdfDetail } from "@/components/takeoff/review/pdf-visible-detail";
import { pdfBaseCanvasPixels, PLAN_MAX_ZOOM } from "@/lib/takeoff/pdf-page-geometry";

/** Keep quarter steps near fit. At high magnification, step through 2, 3, 4, 6, 8, ... */
const stops = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 6, 8, 12, 16, 24, 32, 48, PLAN_MAX_ZOOM];
export function pdfZoomStep(zoom: number, direction: number) {
  return direction > 0
    ? stops.find(value => value > zoom + 0.0001) ?? PLAN_MAX_ZOOM
    : stops.findLast(value => value < zoom - 0.0001) ?? 0.5;
}

/** A scrollable sheet positions its own tiles. Use the real canvas rect, including any centring
 * and frame padding. The bounded page underneath stays usable while PDF.js draws the detail. */
export function PdfDetailLayer({ frame, sheet, page, scale }: {
  frame: RefObject<HTMLElement | null>;
  sheet: RefObject<HTMLCanvasElement | null>;
  page: PDFPageProxy | null;
  scale: number;
}) {
  const first = useRef<HTMLCanvasElement>(null);
  const second = useRef<HTMLCanvasElement>(null);
  const tiles = useRef<PdfDetailTiles | null>(null);
  useLayoutEffect(() => {
    const set = new PdfDetailTiles([first.current!, second.current!], false);
    tiles.current = set;
    return () => { set.clear(); tiles.current = null; };
  }, []);
  useLayoutEffect(() => {
    const root = frame.current, canvas = sheet.current, set = tiles.current;
    if (!set) return;
    set.follow(page, scale);
    if (!root || !canvas || !page || !(scale > 0)) return;
    let timer: number | undefined;
    let pending: RenderTask | undefined;
    function cancel() {
      window.clearTimeout(timer);
      pending?.cancel();
      pending = undefined;
    }
    const draw = async () => {
      const view = root.getBoundingClientRect(), rect = canvas.getBoundingClientRect();
      try {
        const detail = preparePdfDetail(page, scale, { width: root.clientWidth, height: root.clientHeight },
          { x: rect.left - view.left - root.clientLeft, y: rect.top - view.top - root.clientTop }, pdfBaseCanvasPixels());
        if (!detail) { set.clear(); return; }
        if (set.restore(page, detail)) return;
        const target = set.target();
        const job = detail.render(target);
        pending = job;
        await job.promise;
        if (pending === job) { pending = undefined; set.show(target, page, detail); }
      } catch {
        // A cancelled or unavailable tile must never hide the complete page.
      }
    };
    const schedule = () => {
      cancel();
      timer = window.setTimeout(() => { void draw(); }, 90);
    };
    schedule();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(root);
    root.addEventListener("scroll", schedule, { passive: true });
    return () => { cancel(); observer?.disconnect(); root.removeEventListener("scroll", schedule); };
  }, [frame, sheet, page, scale]);
  return <>
    <canvas ref={first} hidden aria-hidden="true" className="pointer-events-none absolute max-w-none" />
    <canvas ref={second} hidden aria-hidden="true" className="pointer-events-none absolute max-w-none" />
  </>;
}
