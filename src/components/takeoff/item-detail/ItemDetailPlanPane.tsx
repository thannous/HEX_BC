"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent,
  type ReactNode, type RefObject } from "react";
import { ChevronLeft, ChevronRight, Maximize2, Minus, Plus } from "lucide-react";

import { useTakeoffToolView, type TakeoffToolPlanIdentity } from "@/components/takeoff/takeoff-tool-view";
import { usePdfPage, type PdfPageGeometry, type PdfPageSource } from "@/components/takeoff/review/usePdfPage";
import { useCountSymbolReviewQueue } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import type { ItemDetailPlanView } from "@/lib/takeoff/item-detail-contracts";
import {
  ITEM_DETAIL_PAGE_FAILURE_LABELS,
  ITEM_DETAIL_PLAN_UNAVAILABLE_LABELS,
  formatItemDetailDate,
} from "@/lib/takeoff/item-detail-labels";
import { zoomedBy, type PdfPageSize, type PdfPoint } from "@/lib/takeoff/pdf-page-geometry";
import { cn } from "@/lib/utils";

/**
 * The centre of the detail of an item: its plan's page, drawn by the review's page reader from the bytes the server
 * resolved (the copy a reading sealed, or the dossier's current copy signed for the member by that resolution), with or
 * without a vector reading. The PDF stays loaded by the identity of its bytes: a page turned renders, it does not load. One page at a time; zoom with the buttons or Ctrl/⌘ + wheel, pan by dragging; the pages worth
 * turning to (the observations', the pages searched) in a list. When the bytes cannot be shown the plan is named with
 * what is known of it, never replaced by another copy.
 */

export type ItemDetailPlanResolution =
  | { state: "none" }
  | { state: "loading" }
  /** `retry`: read the plan again, offered after a failure that may pass. */
  | { state: "error"; message: string; retry?: () => void }
  | { state: "ready"; view: ItemDetailPlanView };

type View = { zoom: number; offset: { x: number; y: number } };
/** A reading that ran to its end: a failed or stopped job also records when it ended, never when it read the plan. */
const READ_TO_THE_END = new Set(["completed", "applied"]);
const FITTED: View = { zoom: 1, offset: { x: 0, y: 0 } };

/**
 * The page drawn, for what a caller lays over it (the counted marks): its size at scale 1 and its geometry, the screen's
 * scale and pan, the frame's size, and how to bring a point of the visible page (normalised) to the frame's centre.
 */
export type ItemDetailPageFrame = {
  page: number;
  size: PdfPageSize;
  geometry: PdfPageGeometry | null;
  scale: number;
  offset: PdfPoint;
  frame: { width: number; height: number };
  centre: (point: PdfPoint) => void;
  /** Whether the sheet is drawn: this page's render at this scale completed (a known size alone is not a page seen). */
  painted: boolean;
  fittedByUser?: boolean;
  /** Pixels of the attested reading, shared with the symbol review on this page. */
  drawing?: { answerId: string; canvas: RefObject<HTMLCanvasElement | null> };
};

/** opening: the bytes are asked; served: the route served them (the attested route checks their digest); failed. */
export type ItemDetailDocumentState = "opening" | "served" | "failed" | null;

/** The identity of the bytes a resolution names (the copy and its generation), and where to fetch them now. */
export function itemDetailPlanPdfSource(view: ItemDetailPlanView | null): { key: string; href: string } | null {
  if (!view) return null;
  const { document } = view;
  if (document.kind === "attested") return { key: `attested:${document.href}`, href: document.href };
  if (document.kind === "dossier") return { key: `dossier:${document.planFileId}:${view.plan.generation ?? ""}`, href: document.url };
  return null;
}

export function ItemDetailPlanPane({ resolution, page, requestedMissing, pagesOfInterest, onPage, onDocumentState, emptyMessage,
  tools, layer, toolQuery, toolIdentity, fitFrame = false, frameClassName, scopedPages = false, atelierProof, workshopZoom }: {
  toolQuery?: string;
  toolIdentity?: TakeoffToolPlanIdentity;
  resolution: ItemDetailPlanResolution;
  page: number;
  requestedMissing: boolean;
  pagesOfInterest: readonly number[];
  onPage?: (page: number) => void;
  onDocumentState?: (state: ItemDetailDocumentState) => void;
  emptyMessage: string;
  /** Fit and centre the whole page within the available frame. */
  fitFrame?: boolean;
  frameClassName?: string;
  scopedPages?: boolean;
  atelierProof?: { query: string; answerRevision: string; visitId: number };
  workshopZoom?: { value: number; set: (zoom: number) => void };
  /** Commands of the caller in the plan's toolbar, after the zoom. */
  tools?: ReactNode;
  /** What the caller draws over the page, once it is drawn, in the page's own frame (it zooms and pans with it). */
  layer?: (frame: ItemDetailPageFrame) => ReactNode;
}) {
  const view = resolution.state === "ready" ? resolution.view : null;
  const bytes = itemDetailPlanPdfSource(view);
  // The latest address of these bytes, read when they are loaded: a new resolution of the same copy loads nothing again.
  const href = useRef<string | null>(null);
  href.current = bytes?.href ?? null;
  const bytesKey = bytes?.key ?? null;
  const source = useMemo<PdfPageSource | null>(() => (bytesKey ? { key: bytesKey, url: async () => href.current } : null), [bytesKey]);
  const canvas = useRef<HTMLCanvasElement>(null);
  const title = useRef<HTMLSpanElement>(null);
  const detailCanvas = useRef<HTMLCanvasElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
  const frameWidth = frameSize.width;
  const review = useCountSymbolReviewQueue();
  const reviewing = review?.queue != null;
  const reviewZoom = workshopZoom?.value ?? (reviewing ? review.zoom ?? 1 : 1);
  const keepReviewZoom = workshopZoom?.set ?? (reviewing ? review.setZoom : undefined);
  // Pan belongs to a sheet. The guided review shares only the zoom, including when a filtered reader remounts.
  const viewKey = `${source?.key ?? ""}:${page}`;
  const [shownView, setShownView] = useState<{ key: string; view: View; fittedByUser?: boolean }>({ key: viewKey, view: { ...FITTED, zoom: reviewZoom } });
  const current = shownView.key === viewKey ? shownView.view : { ...FITTED, zoom: reviewZoom };
  const fittedByUser = shownView.key === viewKey && !!shownView.fittedByUser;
  const change = (next: (value: View) => View, adjusted?: boolean) =>
    setShownView({ key: viewKey, view: next(current), fittedByUser: adjusted });
  useLayoutEffect(() => {
    if (shownView.key === viewKey) keepReviewZoom?.(shownView.view.zoom);
  }, [keepReviewZoom, shownView.key, shownView.view.zoom, viewKey]);

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setFrameSize((value) => value.width === element.clientWidth && value.height === element.clientHeight ? value
      : { width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The plan's size is known once its page is read; until then the canvas is not drawn.
  const [size, setSize] = useState<{ key: string; width: number; height: number } | null>(null);
  const pageSizeAtScaleOne = size?.key === viewKey ? size : null;
  const widthFit = pageSizeAtScaleOne ? (frameWidth > 0 ? frameWidth / pageSizeAtScaleOne.width : 0.25) : 0;
  const fit = fitFrame && pageSizeAtScaleOne && frameSize.height > 0
    ? Math.min(widthFit, frameSize.height / pageSizeAtScaleOne.height)
    : widthFit;
  const scale = fit * current.zoom;
  const centreX = fitFrame && pageSizeAtScaleOne ? (frameWidth - pageSizeAtScaleOne.width * scale) / 2 : 0;
  const centreY = fitFrame && pageSizeAtScaleOne ? (frameSize.height - pageSizeAtScaleOne.height * scale) / 2 : 0;
  const offset = useMemo(() => ({ x: current.offset.x + centreX, y: current.offset.y + centreY }), [current.offset, centreX, centreY]);
  const reader = usePdfPage({ source, page: source ? page : null, scale, canvas, detailCanvas, frame, offset });
  const currentFailure = reader.currentFailure;
  if (reader.size && (size?.key !== viewKey || size.width !== reader.size.width || size.height !== reader.size.height))
    setSize({ key: viewKey, width: reader.size.width, height: reader.size.height });
  const documentState: ItemDetailDocumentState = !source ? null
    : currentFailure === "unavailable" || currentFailure === "load_failed" ? "failed"
      : reader.pageCount !== null ? "served" : "opening";
  useEffect(() => {
    onDocumentState?.(documentState);
  }, [documentState, onDocumentState]);

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setShownView((value) => {
        const view = value.key === viewKey ? value.view : { ...FITTED, zoom: reviewZoom };
        return { key: viewKey, view: { ...view, zoom: zoomedBy(view.zoom, event.deltaY < 0 ? 1.15 : 1 / 1.15) } };
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [reviewZoom, viewKey]);

  const pageCount = reader.pageCount ?? view?.plan.pageCount ?? null;
  const pageChoices = [...new Set([...pagesOfInterest, page])].sort((left, right) => left - right);
  const index = pageChoices.indexOf(page);
  const previous = scopedPages ? pageChoices[index - 1] : page > 1 ? page - 1 : undefined;
  const next = scopedPages ? pageChoices[index + 1] : pageCount !== null && page < pageCount ? page + 1 : undefined;
  const rendering = reader.loading || reader.rendering;
  const unavailable = view?.document.kind === "unavailable" ? ITEM_DETAIL_PLAN_UNAVAILABLE_LABELS[view.document.reason] : null;
  const failure = !onPage && currentFailure === "load_failed" && view?.document.kind === "attested"
    ? "Impossible d’ouvrir la copie d’origine de cette analyse."
    : currentFailure ? ITEM_DETAIL_PAGE_FAILURE_LABELS[currentFailure] : null;
  const message = resolution.state === "none" ? emptyMessage : resolution.state === "error" ? resolution.message : unavailable ?? failure;
  const planName = view?.plan.name ?? null;
  const toolView = useMemo(() => toolQuery !== undefined && toolIdentity?.page === page && toolIdentity.documentKey === bytesKey ? {
    query: toolQuery, identity: toolIdentity, name: planName, painted: reader.painted && !message, unavailable: message,
  } : null, [toolQuery, toolIdentity, bytesKey, planName, page, reader.painted, message]);
  useTakeoffToolView("plan", toolView);
  const atelierQuery = atelierProof?.query;
  const answerRevision = atelierProof?.answerRevision;
  const visitId = atelierProof?.visitId;
  const atelierPlan = useMemo(() => atelierQuery === undefined || answerRevision === undefined || visitId === undefined ? null : {
    name: planName, query: atelierQuery, answerRevision, visitId, painted: reader.painted && !message, unavailable: message,
  }, [planName, atelierQuery, answerRevision, visitId, reader.painted, message]);
  useTakeoffToolView("atelierPlan", atelierPlan);

  const pageSize = reader.size;
  const centre = useCallback((point: PdfPoint) => {
    if (!pageSize || !(scale > 0)) return;
    const offset = { x: frameSize.width / 2 - point.x * pageSize.width * scale - centreX,
      y: frameSize.height / 2 - point.y * pageSize.height * scale - centreY };
    setShownView((value) => ({ key: viewKey, view: { zoom: value.key === viewKey ? value.view.zoom : reviewZoom, offset } }));
  }, [centreX, centreY, frameSize, pageSize, reviewZoom, scale, viewKey]);
  const { painted } = reader;
  const attestedAnswerId = view?.document.kind === "attested" ? view.reading?.answer?.answerId : undefined;
  const drawing = useMemo(() => attestedAnswerId ? { answerId: attestedAnswerId, canvas } : undefined, [attestedAnswerId]);
  const pageFrame = useMemo<ItemDetailPageFrame | null>(() => (pageSize && scale > 0 && !currentFailure
    ? { page, size: pageSize, geometry: reader.geometry, scale, offset, frame: frameSize, centre, painted, drawing, fittedByUser } : null),
  [centre, offset, fittedByUser, frameSize, page, pageSize, painted, drawing, currentFailure, reader.geometry, scale]);
  const onPointerDown = (event: ReactPointerEvent) => {
    drag.current = { x: event.clientX - current.offset.x, y: event.clientY - current.offset.y };
  };
  const onPointerMove = (event: ReactPointerEvent) => {
    const start = drag.current;
    if (start) change((value) => ({ ...value, offset: { x: event.clientX - start.x, y: event.clientY - start.y } }));
  };

  return (
    <section aria-label="Plan du poste" className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-subtle">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-4 py-2">
        <span ref={title} tabIndex={-1} className="min-w-0 truncate text-sm font-medium text-foreground" title={view?.plan.name}>
          {view?.plan.name ?? (resolution.state === "loading" ? "Plan…" : "Plan")}
        </span>
        {view && onPage ? (
          <nav aria-label="Pages du plan" className="flex items-center gap-1">
            <Button size="icon-xs" variant="ghost" aria-label="Page précédente" disabled={previous === undefined}
              onClick={() => { if (previous !== undefined) onPage(previous); }}>
              <ChevronLeft className="size-4" />
            </Button>
            <label className="sr-only" htmlFor="poste-detail-page">Page affichée</label>
            <NativeSelect id="poste-detail-page" size="sm" className="w-28" value={String(page)} onChange={(event) => onPage(Number(event.target.value))}>
              {pageChoices.map((choice) => (
                <option key={choice} value={choice}>{`Page ${choice}`}{pagesOfInterest.includes(choice) ? " ●" : ""}</option>
              ))}
            </NativeSelect>
            <span className="whitespace-nowrap text-xs text-muted-foreground">{pageCount ? `sur ${pageCount}` : ""}</span>
            <Button size="icon-xs" variant="ghost" aria-label="Page suivante" disabled={next === undefined}
              onClick={() => { if (next !== undefined) onPage(next); }}>
              <ChevronRight className="size-4" />
            </Button>
          </nav>
        ) : null}
        <div role="toolbar" aria-label="Zoom du plan" className="ml-auto flex min-w-0 flex-wrap items-center gap-1">
          <Button size="icon-xs" variant="outline" aria-label="Zoom arrière" onClick={() => change((value) => ({ ...value, zoom: zoomedBy(value.zoom, 1 / 1.25) }))}>
            <Minus className="size-4" />
          </Button>
          <Button size="xs" variant="outline" onClick={() => change((value) => ({ ...value, zoom: 1 }))}>100 %</Button>
          <Button size="icon-xs" variant="outline" aria-label="Zoom avant" onClick={() => change((value) => ({ ...value, zoom: zoomedBy(value.zoom, 1.25) }))}>
            <Plus className="size-4" />
          </Button>
          <Button size="xs" variant="ghost" onClick={() => change(() => FITTED, true)}><Maximize2 className="mr-1 size-4" />Ajuster</Button>
          {tools}
          {fitFrame ? <span className="ml-1 size-4 shrink-0">
            {rendering ? <Spinner aria-label="Rendu du plan" className="size-4" /> : null}
          </span> : rendering ? <Spinner aria-label="Rendu du plan" className="ml-1 size-4" /> : null}
        </div>
      </div>
      {requestedMissing ? (
        <p role="status" className="shrink-0 border-b border-border bg-warning-light px-4 py-2 text-xs">
          La page demandée n’existe pas sur ce plan : la première page est affichée.
        </p>
      ) : null}
      <div ref={frame} data-testid="poste-detail-plan" className={cn("relative min-h-[20rem] flex-1 cursor-grab overflow-hidden", frameClassName)}
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={() => { drag.current = null; }}
        onPointerLeave={() => { drag.current = null; }}>
        <div className="absolute left-0 top-0" style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}>
          <canvas ref={canvas} aria-label={view ? `${view.plan.name}, page ${page}` : undefined} role="img" className="block bg-paper shadow-sm" />
          <canvas ref={detailCanvas} hidden aria-hidden className="pointer-events-none absolute" />
          {layer && pageFrame ? layer(pageFrame) : null}
        </div>
        {message !== null ? (
          <div className="absolute inset-0 flex items-start justify-center p-6">
            <div role="status" className="max-w-md space-y-1 rounded-control border border-border bg-surface p-4 text-sm shadow-sm">
              <p className="font-medium text-foreground">
                {message}
              </p>
              {resolution.state === "error" && resolution.retry ? (
                // The button goes with the error: the keyboard waits on the plan's name, read when the plan is.
                <Button size="xs" variant="outline" className="mt-2" onClick={() => {
                  title.current?.focus({ preventScroll: true });
                  resolution.retry?.();
                }}>Réessayer</Button>
              ) : null}
              {view && unavailable ? (
                <p className="text-xs text-muted-foreground">
                  {view.plan.name}{view.plan.generation ? ` · génération ${view.plan.generation}` : ""}
                  {view.reading?.finishedAt && READ_TO_THE_END.has(view.reading.status)
                    ? ` · lu le ${formatItemDetailDate(view.reading.finishedAt)}` : ""}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}
        {resolution.state === "loading" ? (
          <p className="absolute left-3 top-3 flex items-center gap-2 text-xs text-muted-foreground"><Spinner aria-label="Chargement" />Chargement du plan…</p>
        ) : null}
      </div>
    </section>
  );
}
