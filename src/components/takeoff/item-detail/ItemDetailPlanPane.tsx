"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { ChevronLeft, ChevronRight, Maximize2, Minus, Plus } from "lucide-react";

import { shownPageStrokesReader, type ReadShownPageStrokes } from "@/components/plan-traces/readShownPageStrokes";
import { useTakeoffToolView, type TakeoffToolPlanIdentity } from "@/components/takeoff/takeoff-tool-view";
import { PALM_AFTER_PEN_MS, PALM_CONTACT_PX, PLAN_POINTER_SLOP } from "@/lib/takeoff/plan-pointer-arbitration";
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
 *
 * `useItemDetailPlan` holds the page, its zoom and its pan; its pieces (the frame, the page list, the zoom, the message)
 * are laid where a screen wants them: `ItemDetailPlanPane` stacks them in one column, a workspace scatters them over its
 * floating parts.
 */

export type ItemDetailPlanResolution =
  | { state: "none" }
  | { state: "loading" }
  /** `retry`: read the plan again, offered after a failure that may pass. */
  | { state: "error"; message: string; retry?: () => void }
  | { state: "ready"; view: ItemDetailPlanView };

/** What the floating parts of a workspace cover on each edge of the frame, in pixels: the plan fits in what is left. */
export type ItemDetailPlanInsets = { top: number; right: number; bottom: number; left: number };

/** The fit a view was zoomed or panned from: kept once the member moved the plan, so a panel opening does not move it. */
type Basis = { fit: number; x: number; y: number };
type View = { zoom: number; offset: { x: number; y: number }; basis?: Basis };
type PlanDrag = { pointerId: number; origin: PdfPoint; offset: PdfPoint; moved: boolean };
type Pinch = { midpoint: PdfPoint; distance: number };
/** A press that moved less than this is a tap, not a pan: the shared arbitration's slop, per pointer (a finger wider). */
/** Keeps a pointer on the frame; one already lifted (its up racing this handler) has nothing left to keep. */
function captureOn(element: Element, pointerId: number) {
  try {
    element.setPointerCapture?.(pointerId);
  } catch {
    // The pointer is gone: its up or cancel is on its way.
  }
}
const dragSlop = (pointerType: string) => PLAN_POINTER_SLOP[pointerType === "touch" ? "touch" : pointerType === "pen" ? "pen" : "mouse"];
const WORKSPACE_MAX_ZOOM = 16;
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
  /** Reads the printed strokes of this page in the browser (the hand measures' snapping and runs), when pdf.js has it. */
  drawnStrokes?: ReadShownPageStrokes;
  /** Keeps the plan where it is now: a panel folding or a card appearing no longer re-fits it under the member's hand. */
  hold?: () => void;
  /** Whether two fingers were on the plan since this time (event timestamps): their lift is a pinch's end, not a tap. */
  pinchedSince?: (t: number) => boolean;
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

type PlanOptions = {
  toolQuery?: string;
  toolIdentity?: TakeoffToolPlanIdentity;
  resolution: ItemDetailPlanResolution;
  page: number;
  pagesOfInterest: readonly number[];
  onPage?: (page: number) => void;
  onDocumentState?: (state: ItemDetailDocumentState) => void;
  emptyMessage: string;
  /** Fit and centre the whole page within the available frame. */
  fitFrame?: boolean;
  /**
   * Fit and centre the whole page within what the floating parts leave free. While the view is fitted it follows them;
   * once the member zoomed or panned, the plan stays where they put it.
   */
  insets?: ItemDetailPlanInsets;
  scopedPages?: boolean;
  atelierProof?: { query: string; answerRevision: string; visitId: number };
  workshopZoom?: { value: number; set: (zoom: number) => void };
};

const NO_INSETS: ItemDetailPlanInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export function useItemDetailPlan({ resolution, page, pagesOfInterest, onPage, onDocumentState, emptyMessage, toolQuery,
  toolIdentity, fitFrame = false, insets, scopedPages = false, atelierProof, workshopZoom }: PlanOptions) {
  const view = resolution.state === "ready" ? resolution.view : null;
  const bytes = itemDetailPlanPdfSource(view);
  // The latest address of these bytes, read when they are loaded: a new resolution of the same copy loads nothing again.
  const href = useRef<string | null>(null);
  href.current = bytes?.href ?? null;
  const bytesKey = bytes?.key ?? null;
  const source = useMemo<PdfPageSource | null>(() => (bytesKey ? { key: bytesKey, url: async () => href.current } : null), [bytesKey]);
  // The frame and its canvases as they are on the page now: the frame may be mounted again under this hook (a screen
  // keys what holds it, as the item detail its marks' scope by the estimate), and all that observes, listens and draws
  // follows the elements given, never the first ones. Each new frame starts from the fitted view, as a new plan does.
  const [frameElement, attachFrame] = useState<HTMLDivElement | null>(null);
  const [canvasElement, attachCanvas] = useState<HTMLCanvasElement | null>(null);
  const [detailElement, attachDetailCanvas] = useState<HTMLCanvasElement | null>(null);
  const frame = useMemo(() => ({ current: frameElement }), [frameElement]);
  const canvas = useMemo(() => ({ current: canvasElement }), [canvasElement]);
  const detailCanvas = useMemo(() => ({ current: detailElement }), [detailElement]);
  const title = useRef<HTMLSpanElement>(null);
  const drag = useRef<PlanDrag | null>(null);
  const press = useRef<{ pointerId: number; target: Element } | null>(null);
  const touches = useRef(new Map<number, PdfPoint>());
  const pinch = useRef<Pinch | null>(null);
  const suppressClick = useRef(false);
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
  const frameWidth = frameSize.width;
  const review = useCountSymbolReviewQueue();
  const reviewing = review?.queue != null;
  const reviewZoom = workshopZoom?.value ?? (reviewing ? review.zoom ?? 1 : 1);
  const keepReviewZoom = workshopZoom?.set ?? (reviewing ? review.setZoom : undefined);
  // Pan belongs to a sheet. The guided review shares only the zoom, including when a filtered reader remounts.
  const viewKey = `${source?.key ?? ""}:${page}`;
  const [shownView, setShownView] = useState<{ key: string; frame: HTMLElement | null; view: View; fittedByUser?: boolean }>(
    { key: viewKey, frame: null, view: { ...FITTED, zoom: reviewZoom } });
  // The member's view of this page in this frame.
  const shownHere = shownView.key === viewKey && shownView.frame === frameElement;
  const current = shownHere ? shownView.view : { ...FITTED, zoom: reviewZoom };
  const fittedByUser = shownHere && !!shownView.fittedByUser;
  const shownZoom = shownHere ? shownView.view.zoom : null;
  useLayoutEffect(() => {
    if (shownZoom !== null) keepReviewZoom?.(shownZoom);
  }, [keepReviewZoom, shownZoom]);

  useLayoutEffect(() => {
    const element = frameElement;
    if (!element) return;
    const measure = () => setFrameSize((value) => value.width === element.clientWidth && value.height === element.clientHeight ? value
      : { width: element.clientWidth, height: element.clientHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [frameElement]);

  // The plan's size is known once its page is read; until then the canvas is not drawn.
  const [size, setSize] = useState<{ key: string; width: number; height: number } | null>(null);
  const pageSizeAtScaleOne = size?.key === viewKey ? size : null;
  const free = insets ?? NO_INSETS;
  const freeWidth = Math.max(0, frameWidth - free.left - free.right);
  const freeHeight = Math.max(0, frameSize.height - free.top - free.bottom);
  const contained = fitFrame || insets !== undefined;
  const widthFit = pageSizeAtScaleOne ? (frameWidth > 0 ? frameWidth / pageSizeAtScaleOne.width : 0.25) : 0;
  const liveBasis: Basis = {
    fit: contained && pageSizeAtScaleOne && freeHeight > 0 && freeWidth > 0
      ? Math.min(freeWidth / pageSizeAtScaleOne.width, freeHeight / pageSizeAtScaleOne.height) : widthFit,
    x: free.left + freeWidth / 2,
    y: free.top + freeHeight / 2,
  };
  const basis = current.basis ?? liveBasis;
  const scale = basis.fit * current.zoom;
  const centreX = contained && pageSizeAtScaleOne ? basis.x - (pageSizeAtScaleOne.width * scale) / 2 : 0;
  const centreY = contained && pageSizeAtScaleOne ? basis.y - (pageSizeAtScaleOne.height * scale) / 2 : 0;
  // Only a workspace keeps the member's view when its panels move; the stacked pane follows its frame as before.
  const latestBasis = useRef(liveBasis);
  latestBasis.current = liveBasis;
  const keepBasis = useCallback((value: View): View => (insets !== undefined && !value.basis && pageSizeAtScaleOne
    ? { ...value, basis: latestBasis.current } : value), [insets, pageSizeAtScaleOne]);
  const change = (next: (value: View) => View, adjusted?: boolean) =>
    setShownView({ key: viewKey, frame: frameElement, view: adjusted ? next(current) : keepBasis(next(current)), fittedByUser: adjusted });
  const maxZoom = insets !== undefined ? WORKSPACE_MAX_ZOOM : undefined;
  const zoomAt = useCallback((factor: number, anchor: PdfPoint, nextAnchor = anchor) => {
    setShownView((state) => {
      const previous = state.key === viewKey && state.frame === frameElement ? state.view : { ...FITTED, zoom: reviewZoom };
      const view = keepBasis(previous);
      const centre = contained ? view.basis ?? latestBasis.current : FITTED.offset;
      const zoom = zoomedBy(view.zoom, factor, maxZoom);
      const ratio = zoom / view.zoom;
      return { key: viewKey, frame: frameElement, view: { ...view, zoom, offset: {
        x: nextAnchor.x - centre.x - (anchor.x - centre.x - view.offset.x) * ratio,
        y: nextAnchor.y - centre.y - (anchor.y - centre.y - view.offset.y) * ratio,
      } } };
    });
  }, [contained, frameElement, keepBasis, maxZoom, reviewZoom, viewKey]);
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
    const element = frameElement;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (event.deltaY === 0) return;
      // A drawing tool can capture the pointer before the frame gets its own drag. Keep the tool's coordinates stable.
      const down = press.current;
      if (down) {
        for (let target: Element | null = down.target; target && target !== element; target = target.parentElement) {
          if (target.hasPointerCapture?.(down.pointerId)) return;
        }
      }
      if (drag.current) {
        suppressClick.current = true;
        drag.current = null;
      }
      const rect = element.getBoundingClientRect();
      zoomAt(event.deltaY < 0 ? 1.15 : 1 / 1.15, { x: event.clientX - rect.left, y: event.clientY - rect.top });
    };
    element.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => element.removeEventListener("wheel", onWheel, { capture: true });
  }, [frameElement, zoomAt]);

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
    // A workspace brings the point to the middle of what its panels leave free, not under a panel.
    const target = insets !== undefined ? { x: basis.x, y: basis.y } : { x: frameSize.width / 2, y: frameSize.height / 2 };
    const offset = { x: target.x - point.x * pageSize.width * scale - centreX, y: target.y - point.y * pageSize.height * scale - centreY };
    setShownView((value) => {
      const here = value.key === viewKey && value.frame === frameElement;
      return { key: viewKey, frame: frameElement, view: keepBasis({ zoom: here ? value.view.zoom : reviewZoom, offset,
        basis: here ? value.view.basis : undefined }) };
    });
  }, [basis.x, basis.y, centreX, centreY, frameElement, frameSize, insets, keepBasis, pageSize, reviewZoom, scale, viewKey]);
  const { painted } = reader;
  const attestedAnswerId = view?.document.kind === "attested" ? view.reading?.answer?.answerId : undefined;
  const drawing = useMemo(() => attestedAnswerId ? { answerId: attestedAnswerId, canvas } : undefined, [attestedAnswerId, canvas]);
  const { pdfPage, optionalContent } = reader;
  const drawnStrokes = useMemo(() => pdfPage ? shownPageStrokesReader(pdfPage, optionalContent) : undefined, [pdfPage, optionalContent]);
  // Pins the fitted view (its basis) once, so that later changes of what the panels leave free do not move the plan.
  const latestChange = useRef(change);
  latestChange.current = change;
  const hold = useCallback(() => latestChange.current((value) => value), []);
  const pinchAt = useRef(-Infinity);
  const pinchedSince = useCallback((t: number) => pinchAt.current >= t, []);
  const pageFrame = useMemo<ItemDetailPageFrame | null>(() => (pageSize && scale > 0 && !currentFailure
    ? { page, size: pageSize, geometry: reader.geometry, scale, offset, frame: frameSize, centre, painted, drawing, fittedByUser, drawnStrokes,
      hold, pinchedSince } : null),
  [centre, offset, fittedByUser, frameSize, page, pageSize, painted, drawing, currentFailure, reader.geometry, scale, drawnStrokes, hold, pinchedSince]);
  // A pen on the plan, and when it last lifted: a touch then is the palm resting beside it (the shared arbitration's rule).
  const penDown = useRef(false);
  const penLiftedAt = useRef(-Infinity);
  function touchPoint(event: ReactPointerEvent<HTMLDivElement>): PdfPoint {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }
  function currentPinch(): Pinch | null {
    const [first, second] = touches.current.values();
    if (!first || !second) return null;
    const distance = Math.hypot(first.x - second.x, first.y - second.y);
    return distance > 0 ? { distance, midpoint: { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 } } : null;
  }
  function endPointer(event: ReactPointerEvent<HTMLDivElement>) {
    if (touches.current.delete(event.pointerId)) pinch.current = null;
    if (drag.current?.pointerId === event.pointerId) drag.current = null;
    if (press.current?.pointerId === event.pointerId) press.current = null;
  }
  const pointer = {
    onPointerDownCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "pen") penDown.current = true;
      // A palm beside a pen moves nothing and reaches no tool: a touch while the pen is down, just after it lifted, or
      // wider than a fingertip once a pen is in use.
      if (event.pointerType === "touch" && (penDown.current || event.timeStamp - penLiftedAt.current < PALM_AFTER_PEN_MS
        || (penLiftedAt.current > -Infinity && Math.max(event.width || 1, event.height || 1) > PALM_CONTACT_PX))) {
        event.stopPropagation();
        return;
      }
      if (event.button !== 0) return;
      if (event.isPrimary && touches.current.size === 0) {
        suppressClick.current = false;
        if (event.target instanceof Element) press.current = { pointerId: event.pointerId, target: event.target };
      }
      if (insets !== undefined && event.pointerType === "touch") {
        if (touches.current.size === 2) { event.stopPropagation(); return; }
        // The first touch still reaches any drawing tool. A second touch transfers both pointers to the plan.
        touches.current.set(event.pointerId, touchPoint(event));
        if (touches.current.size === 2) {
          event.stopPropagation();
          pinchAt.current = event.timeStamp;
          drag.current = null;
          suppressClick.current = true;
          pinch.current = currentPinch();
          for (const id of touches.current.keys()) captureOn(event.currentTarget, id);
        }
      }
    },
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || event.isPrimary === false) return;
      drag.current = { pointerId: event.pointerId, origin: { x: event.clientX, y: event.clientY }, offset: current.offset, moved: false };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (touches.current.has(event.pointerId)) {
        touches.current.set(event.pointerId, touchPoint(event));
        if (touches.current.size === 2) {
          pinchAt.current = event.timeStamp;
          const previous = pinch.current;
          const next = currentPinch();
          pinch.current = next;
          if (previous && next) zoomAt(next.distance / previous.distance, previous.midpoint, next.midpoint);
          return;
        }
      }
      const start = drag.current;
      if (!start || start.pointerId !== event.pointerId) return;
      const x = event.clientX - start.origin.x, y = event.clientY - start.origin.y;
      if (!start.moved) {
        if (Math.hypot(x, y) < dragSlop(event.pointerType)) return;
        start.moved = true;
        suppressClick.current = true;
        captureOn(event.currentTarget, event.pointerId);
      }
      change((value) => ({ ...value, offset: { x: start.offset.x + x, y: start.offset.y + y } }));
    },
    onPointerUpCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "pen") {
        penDown.current = false;
        penLiftedAt.current = event.timeStamp;
      }
      if (touches.current.has(event.pointerId) && suppressClick.current) event.stopPropagation();
      endPointer(event);
    },
    onPointerCancelCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.pointerType === "pen") {
        penDown.current = false;
        penLiftedAt.current = event.timeStamp;
      }
      endPointer(event);
    },
    onPointerLeave: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) endPointer(event);
    },
    onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.target === event.currentTarget) endPointer(event);
    },
    onClickCapture: (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!suppressClick.current || event.detail === 0) return;
      event.preventDefault();
      event.stopPropagation();
    },
  };

  // Where a workspace fits and centres the plan, in the frame's coordinates: what its floating parts leave free.
  const fitArea = insets !== undefined ? { x: free.left, y: free.top, width: freeWidth, height: freeHeight } : null;
  return {
    resolution, view, page, pageCount, pageChoices, pagesOfInterest, previous, next, onPage, rendering, message, unavailable,
    canvas, detailCanvas, frame, title, offset, pageFrame, pointer, fitArea,
    /** Callback refs of the frame and its canvases (ItemDetailPlanFrame): the hook follows the elements they are given. */
    attach: { frame: attachFrame, canvas: attachCanvas, detailCanvas: attachDetailCanvas },
    zoomOut: () => change((value) => ({ ...value, zoom: zoomedBy(value.zoom, 1 / 1.25, maxZoom) })),
    zoomReset: () => change((value) => ({ ...value, zoom: 1 })),
    zoomIn: () => change((value) => ({ ...value, zoom: zoomedBy(value.zoom, 1.25, maxZoom) })),
    fit: () => change(() => FITTED, true),
  };
}

export type ItemDetailPlan = ReturnType<typeof useItemDetailPlan>;

/** The page drawn and what is laid over it: it takes the pointer (drag pans, Ctrl/⌘ + wheel zooms). */
export function ItemDetailPlanFrame({ plan, layer, className, children }: {
  plan: ItemDetailPlan;
  /** What the caller draws over the page, once it is drawn, in the page's own frame (it zooms and pans with it). */
  layer?: (frame: ItemDetailPageFrame) => ReactNode;
  className?: string;
  /** What sits on the frame, not on the page (a message). */
  children?: ReactNode;
}) {
  const { view, page, offset, pageFrame, fitArea } = plan;
  return (
    <div ref={plan.attach.frame} data-testid="poste-detail-plan"
      className={cn("relative min-h-[20rem] flex-1 cursor-grab overflow-hidden active:cursor-grabbing", fitArea && "touch-none", className)}
      {...plan.pointer}>
      {/* Where the plan is fitted and a mark is brought: the part of the frame the floating panels leave free, read as the
          atelier's plan exposes its own. */}
      {fitArea ? <span data-workshop-fit-area="" aria-hidden="true" className="pointer-events-none absolute"
        style={{ left: fitArea.x, top: fitArea.y, width: fitArea.width, height: fitArea.height }} /> : null}
      <div className="absolute left-0 top-0" style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}>
        <canvas ref={plan.attach.canvas} aria-label={view ? `${view.plan.name}, page ${page}` : undefined} role="img" className="block bg-paper shadow-sm" />
        <canvas ref={plan.attach.detailCanvas} hidden aria-hidden className="pointer-events-none absolute" />
        {layer && pageFrame ? layer(pageFrame) : null}
      </div>
      {children}
    </div>
  );
}

/** The pages worth turning to, with the previous and next ones. */
export function ItemDetailPlanPages({ plan, className }: { plan: ItemDetailPlan; className?: string }) {
  const { onPage, view, previous, next, page, pageChoices, pagesOfInterest, pageCount } = plan;
  if (!view || !onPage) return null;
  return (
    <nav aria-label="Pages du plan" className={cn("flex items-center gap-1", className)}>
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
  );
}

/**
 * Why the page is not shown (no plan, an error, a copy not served), with « Réessayer » after a failure that may pass and
 * what is known of an unavailable plan. `onRetry` says where the keyboard waits while the plan is read again.
 */
export function ItemDetailPlanMessage({ plan, onRetry }: { plan: ItemDetailPlan; onRetry?: () => void }) {
  const { message, resolution, view, unavailable } = plan;
  if (message === null) return null;
  return (
    <>
      <p className="font-medium text-foreground">{message}</p>
      {resolution.state === "error" && resolution.retry ? (
        <Button size="xs" variant="outline" className="mt-2" onClick={() => {
          onRetry?.();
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
    </>
  );
}

/** The plan in one column: its name, pages and zoom above the frame. The affaire's quantity review (the workshop of
 *  AffaireQuantityReview) shows it as the source PDF of a proof whose page has no vector reading. */
export function ItemDetailPlanPane({ tools, layer, frameClassName, requestedMissing, ...options }: PlanOptions & {
  requestedMissing: boolean;
  frameClassName?: string;
  /** Commands of the caller in the plan's toolbar, after the zoom. */
  tools?: ReactNode;
  /** What the caller draws over the page, once it is drawn, in the page's own frame (it zooms and pans with it). */
  layer?: (frame: ItemDetailPageFrame) => ReactNode;
}) {
  const plan = useItemDetailPlan(options);
  const { view, resolution, rendering, message } = plan;
  return (
    <section aria-label="Plan du poste" className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface-subtle">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-4 py-2">
        <span ref={plan.title} tabIndex={-1} className="min-w-0 truncate text-sm font-medium text-foreground" title={view?.plan.name}>
          {view?.plan.name ?? (resolution.state === "loading" ? "Plan…" : "Plan")}
        </span>
        <ItemDetailPlanPages plan={plan} />
        <div role="toolbar" aria-label="Zoom du plan" className="ml-auto flex min-w-0 flex-wrap items-center gap-1">
          <Button size="icon-xs" variant="outline" aria-label="Zoom arrière" onClick={plan.zoomOut}>
            <Minus className="size-4" />
          </Button>
          <Button size="xs" variant="outline" onClick={plan.zoomReset}>100 %</Button>
          <Button size="icon-xs" variant="outline" aria-label="Zoom avant" onClick={plan.zoomIn}>
            <Plus className="size-4" />
          </Button>
          <Button size="xs" variant="ghost" onClick={plan.fit}><Maximize2 className="mr-1 size-4" />Ajuster</Button>
          {tools}
          {options.fitFrame ? <span className="ml-1 size-4 shrink-0">
            {rendering ? <Spinner aria-label="Rendu du plan" className="size-4" /> : null}
          </span> : rendering ? <Spinner aria-label="Rendu du plan" className="ml-1 size-4" /> : null}
        </div>
      </div>
      {requestedMissing ? (
        <p role="status" className="shrink-0 border-b border-border bg-warning-light px-4 py-2 text-xs">
          La page demandée n’existe pas sur ce plan : la première page est affichée.
        </p>
      ) : null}
      <ItemDetailPlanFrame plan={plan} layer={layer} className={frameClassName}>
        {message !== null ? (
          <div className="absolute inset-0 flex items-start justify-center p-6">
            <div role="status" className="max-w-md space-y-1 rounded-control border border-border bg-surface p-4 text-sm shadow-sm">
              {/* The button goes with the error: the keyboard waits on the plan's name, read when the plan is. */}
              <ItemDetailPlanMessage plan={plan} onRetry={() => plan.title.current?.focus({ preventScroll: true })} />
            </div>
          </div>
        ) : null}
        {resolution.state === "loading" ? (
          <p className="absolute left-3 top-3 flex items-center gap-2 text-xs text-muted-foreground"><Spinner aria-label="Chargement" />Chargement du plan…</p>
        ) : null}
      </ItemDetailPlanFrame>
    </section>
  );
}
