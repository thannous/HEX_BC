"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent, type ReactNode, type RefObject } from "react";
import { ChevronLeft, ChevronRight, Maximize2, Minus, Plus, Shapes } from "lucide-react";

import { createShownPageStrokesReader, type ReadShownPageStrokes } from "@/components/plan-traces/readShownPageStrokes";
import { shownPageLabelsReader, type ReadShownPageLabels } from "@/components/plan-traces/readShownPageLabels";
import { focusOffset, planFrame } from "@/lib/takeoff/plan-framing";
import { PlanAnnotationButton } from "@/components/takeoff/plan-annotation-button";
import { usePlanMarkView } from "@/components/takeoff/plan-mark-view";
import { useTakeoffToolView, type TakeoffToolPlanIdentity, type TakeoffToolViews } from "@/components/takeoff/takeoff-tool-view";
import { captureOn, usePlanPan } from "@/components/takeoff/usePlanPan";
import { PALM_AFTER_PEN_MS, PALM_CONTACT_PX, PLAN_POINTER_SLOP, planPointer, planWheelPan, planWheelStep } from "@/lib/takeoff/plan-pointer-arbitration";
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
  planZoomWords,
} from "@/lib/takeoff/item-detail-labels";
import { PLAN_MAX_ZOOM, zoomedBy, type PdfPageSize, type PdfPoint } from "@/lib/takeoff/pdf-page-geometry";
import { broughtScale, PLAN_BRING, type PlanBox } from "@/lib/takeoff/plan-bring";
import { cn } from "@/lib/utils";

import { PlanBroughtOutline } from "./PlanBroughtOutline";
import { animatePlanMove, currentPlacement, type PlanPlacement } from "./planMotion";
import { usePlanLiveView, WHEEL_REST_MS, type PlanGestureOwner, type PlanLiveScope } from "./usePlanLiveView";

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
/** The view the member gave a page in a frame (another page, or the frame mounted again, starts from the fitted view). */
type ShownView = { key: string; frame: HTMLElement | null; view: View; fittedByUser?: boolean };
/** A press that pans: from `origin` (the screen) the page is moved from `offset`; `last`, where the pointer is now. */
type PlanDrag = { pointerId: number; origin: PdfPoint; last: PdfPoint; offset: PdfPoint; moved: boolean };
type Pinch = { midpoint: PdfPoint; distance: number };
type PlanPointer = PlanTap["pointer"];
/** How near a stroke a tap counts as on it, in pixels of the screen at the zoom shown. */
const TAP_REACH_PX = 12;
/** A box drawn at least this large on screen, and in sight, is seen well enough: a bring that may keep the scale keeps it. */
const COMFORTABLE_PX = 24;
/** Who moves the plan in a gesture (usePlanLiveView): a pointer, the two fingers of a pinch, the wheel. */
const byPointer = (pointerId: number): PlanGestureOwner => `pointer:${pointerId}`;
const BY_PINCH: PlanGestureOwner = "pinch";
const BY_WHEEL: PlanGestureOwner = "wheel";
/** What a click on the frame reaches that is not the plan itself: a tap there is the control's, never the plan's. */
const NOT_THE_PLAN = "button, a[href], input, select, textarea, [role='button'], [role='dialog'], [data-plan-tap-ignore]";
/**
 * How far a click brings a box into view, over the fitted size: in a workspace, and in a pane of its own. The member's
 * own zoom goes further (PLAN_MAX_ZOOM): a click on a mark never jumps to a zoom where its surroundings are lost.
 */
const BRING_MAX_ZOOM = { workspace: 16, pane: 8 } as const;
/** A reading that ran to its end: a failed or stopped job also records when it ended, never when it read the plan. */
const READ_TO_THE_END = new Set(["completed", "applied"]);
const FITTED: View = { zoom: 1, offset: { x: 0, y: 0 } };
/** The key of « Symboles identiques » on a plan screen (KeyboardShortcutsModal lists it). */
export const SYMBOL_TOOL_KEY = "S";

/**
 * A press on the plan that neither panned nor pinched (a tap of a finger or a pen, a click). `point`: where, normalised on
 * the page (it may fall off the page); `tolerance`: how near a stroke counts as on it, a dozen pixels of the screen at the
 * zoom shown, as a share of the page's width.
 */
export type PlanTap = { point: PdfPoint; pointer: "mouse" | "pen" | "touch"; tolerance: number };

/**
 * Who hears the plan's taps: one listener at a time. `idle` is asked when a press begins (a tool that ends on its release,
 * as the rectangle of a search, has not ended yet when its click comes): whether no other plan tool takes the press. A
 * press on a control laid over the plan (a mark, a button) is the control's.
 */
export type PlanTapListener = { priority?: boolean; selection?: boolean; idle: () => boolean; tap: (tap: PlanTap) => void };

/**
 * How a box is brought: `keepCloser` keeps a closer view the member chose (a visit from symbol to symbol); `outline`
 * outlines it for a moment (what a list's click brought, which nothing else marks on the plan).
 */
export type PlanBringOptions = { reserve?: { left: number; bottom: number }; keepCloser?: boolean; outline?: boolean;
  /** Zoom only when the box is out of sight or drawn smaller than COMFORTABLE_PX; else keep the scale (centre it only). */
  zoomIfNeeded?: boolean;
  /** The share of the free area the box takes (broughtScale): PLAN_BRING.share, or its zoneShare for a part of the sheet to read. */
  share?: number };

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
  /** When the view was last moved on the member's word (performance.now()): by them, or brought where they asked. */
  movedAt?: () => number;
  /** Pixels of the attested reading, shared with the symbol review on this page. */
  drawing?: { answerId: string; canvas: RefObject<HTMLCanvasElement | null> };
  /** Reads the printed strokes of this page in the browser (the hand measures' snapping and runs), when pdf.js has it. */
  drawnStrokes?: ReadShownPageStrokes;
  /** Reads the printed labels of this page in the browser (« Postes compatibles »), when pdf.js has it. */
  printedLabels?: ReadShownPageLabels;
  /** Keeps the plan where it is now: a panel folding or a card appearing no longer re-fits it under the member's hand. */
  hold?: () => void;
  /** Whether two fingers were on the plan since this time (event timestamps): their lift is a pinch's end, not a tap. */
  pinchedSince?: (t: number) => boolean;
  /** The attested copy shown, as the server finds it again: the reading that sealed it and the copy. */
  attested?: { jobId: string; planFileId: string };
  /** Brings a normalised box of the page to the middle of the free area at the scale of the shared rule (plan-bring.ts). */
  bring: (box: PlanBox, options?: PlanBringOptions) => void;
  /** The part of the frame the floating panels leave free, in the frame's pixels (the whole frame without panels). */
  free: { x: number; y: number; width: number; height: number };
  /** Where a layer lays what stays put while the plan pans and zooms (a bar, markers on the edges): over the frame. */
  overlay: HTMLElement | null;
  /** Listens to the plan's taps until the function returned is called. */
  listenTaps: (listener: PlanTapListener) => () => void;
  /** Present while the pointer selects objects. A tool taking the sheet puts it down. */
  leaveSelection?: () => void;
  /** Brings a box of a page once that page is shown and drawn (the caller turns to it), as `bring`. */
  bringOn: (page: number, box: PlanBox, options?: PlanBringOptions) => void;
  /** « Symboles identiques »'s channel with the plan's toolbar: see PlanSymbolTool. */
  symbols: PlanSymbolTool;
  /**
   * The page as it is drawn now, the same function from one view to the next. What keeps the page in its own state (a
   * scope) keeps only what a pan or a zoom does not change, and reads the rest here when it needs it: every step of a
   * gesture changes `scale`, `offset` and the functions above. Absent where a frame is given by hand (a test).
   */
  latest?: () => ItemDetailPageFrame;
};

/** A place given in fractions of the page's sides, when it is on the page. */
export const onPlanPage = (point: PdfPoint): PdfPoint | null =>
  (point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 ? point : null);

/**
 * The point of the page at a position on a layer that covers its sheet, in CSS pixels of the screen from the layer's
 * corner (what the shared arbitration of pointers gives it); null off the page. The sheet is measured where the screen
 * lays it when the pointer acts, as its corner was: a zoom under way shows it at another scale than the one drawn
 * (usePlanLiveView), and a tap then is on the plan the member sees, not on the one drawn before the zoom.
 */
export function planSheetPoint(layer: Element | null, at: PdfPoint): PdfPoint | null {
  const box = layer?.getBoundingClientRect();
  return box && box.width > 0 && box.height > 0 ? onPlanPage({ x: at.x / box.width, y: at.y / box.height }) : null;
}

/**
 * Between « Symboles identiques » (a layer of the frame) and the plan's toolbar: the layer says whether it can run here
 * and whether it is engaged (armed, searching or showing), the toolbar's button (or its key) asks it to engage or leave
 * (`toggles` counts the asks), and the toolbar lends it its slot at the bottom (`barSlot`), where the search card was.
 */
export type PlanSymbolTool = {
  toggles: number;
  report: (state: { available: boolean; engaged: boolean }) => void;
  barSlot: HTMLElement | null;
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
  /**
   * The reading whose attested copy is shown, when the view names none: the Atelier's source PDF opened from an analysis
   * point knows its reading, not the answer the view would carry. The plan's tools that read the attested copy follow it.
   */
  attestedJobId?: string;
};

const NO_INSETS: ItemDetailPlanInsets = { top: 0, right: 0, bottom: 0, left: 0 };

export function useItemDetailPlan({ resolution, page, pagesOfInterest, onPage, onDocumentState, emptyMessage, toolQuery,
  toolIdentity, fitFrame = false, insets, scopedPages = false, atelierProof, workshopZoom, attestedJobId: knownJobId }: PlanOptions) {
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
  const [spareElement, attachSpareCanvas] = useState<HTMLCanvasElement | null>(null);
  const [spareDetailElement, attachSpareDetailCanvas] = useState<HTMLCanvasElement | null>(null);
  const [overlayElement, attachOverlay] = useState<HTMLDivElement | null>(null);
  const [sheetElement, attachSheet] = useState<HTMLDivElement | null>(null);
  const [barSlot, attachBarSlot] = useState<HTMLDivElement | null>(null);
  const [symbolsState, setSymbolsState] = useState({ available: false, engaged: false });
  const [symbolToggles, setSymbolToggles] = useState(0);
  const reportSymbols = useCallback((state: { available: boolean; engaged: boolean }) => setSymbolsState((value) =>
    value.available === state.available && value.engaged === state.engaged ? value : state), []);
  const symbols = useMemo<PlanSymbolTool>(() => ({ toggles: symbolToggles, report: reportSymbols, barSlot }),
    [barSlot, reportSymbols, symbolToggles]);
  const frame = useMemo(() => ({ current: frameElement }), [frameElement]);
  const canvas = useMemo(() => ({ current: canvasElement }), [canvasElement]);
  const detailCanvas = useMemo(() => ({ current: detailElement }), [detailElement]);
  const spareCanvas = useMemo(() => ({ current: spareElement }), [spareElement]);
  const spareDetailCanvas = useMemo(() => ({ current: spareDetailElement }), [spareDetailElement]);
  const title = useRef<HTMLSpanElement>(null);
  const drag = useRef<PlanDrag | null>(null);
  const press = useRef<{ pointerId: number; target: Element } | null>(null);
  const touches = useRef(new Map<number, PdfPoint>());
  const pinch = useRef<Pinch | null>(null);
  const suppressClick = useRef(false);
  const tapListener = useRef<PlanTapListener | null>(null);
  // Explicit selection receives gaps between the existing hit targets before the idle symbol lookup.
  const [selecting, setSelecting] = useState(false);
  const leaveSelection = useCallback(() => setSelecting(false), []);
  const selectionTap = useRef<PlanTapListener | null>(null);
  const directedTap = useRef<PlanTapListener | null>(null);
  const moving = useRef<Animation | null>(null);
  /**
   * When the view was last moved on the member's word: by them (a drag, a pinch, the wheel, the zoom) or brought where they
   * asked (a mark, a symbol, a point chosen). An answer that comes later, an aim still waiting, does not move it again.
   */
  const movedAtRef = useRef(0);
  const movedAt = useCallback(() => movedAtRef.current, []);
  const tapPress = useRef<{ pointerId: number; pointer: PlanPointer; idle: boolean } | null>(null);
  const listenTaps = useCallback((listener: PlanTapListener) => {
    const slot = listener.priority ? directedTap : listener.selection ? selectionTap : tapListener;
    slot.current = listener;
    return () => { if (slot.current === listener) slot.current = null; };
  }, []);
  const [frameSize, setFrameSize] = useState({ width: 0, height: 0 });
  const frameWidth = frameSize.width;
  const review = useCountSymbolReviewQueue();
  const reviewing = review?.queue != null;
  const reviewZoom = workshopZoom?.value ?? (reviewing ? review.zoom ?? 1 : 1);
  const keepReviewZoom = workshopZoom?.set ?? (reviewing ? review.setZoom : undefined);
  // Pan belongs to a sheet. The guided review shares only the zoom, including when a filtered reader remounts.
  const viewKey = `${source?.key ?? ""}:${page}`;
  const [shownView, setShownView] = useState<ShownView>({ key: viewKey, frame: null, view: { ...FITTED, zoom: reviewZoom } });
  // The member's view of this page in this frame.
  const shownHere = shownView.key === viewKey && shownView.frame === frameElement;
  const current = shownHere ? shownView.view : { ...FITTED, zoom: reviewZoom };
  const fittedByUser = shownHere && !!shownView.fittedByUser;
  const shownZoom = shownHere ? shownView.view.zoom : null;
  // The guided review (or the workshop) shares the zoom: given with the view that changed it, in the same update, and again
  // when the review starts or ends.
  const sharedZoom = useRef<{ keep: typeof keepReviewZoom; zoom: number | null }>({ keep: undefined, zoom: null });
  const shareZoom = useCallback((keep: typeof keepReviewZoom, zoom: number | null) => {
    if (zoom === null || (sharedZoom.current.keep === keep && sharedZoom.current.zoom === zoom)) return;
    sharedZoom.current = { keep, zoom };
    keep?.(zoom);
  }, []);
  useLayoutEffect(() => {
    shareZoom(keepReviewZoom, shownZoom);
  });
  // Every change of the view goes through `updateView`. A step of a gesture (a drag, a pinch, the wheel) is `paced`: it is
  // laid on the sheet outside React, once per animation frame at most, and drawn once when the gesture ends
  // (usePlanLiveView). Each step starts from the view given last, drawn or under way, so none is lost. Any other change is
  // drawn at once, from where the gesture under way had gone.
  const latestView = useRef(shownView);
  const liveScope = useRef<PlanLiveScope<ShownView> | null>(null);
  const live = usePlanLiveView(liveScope);
  const latestScope = useRef({ viewKey, frameElement, reviewZoom, keepReviewZoom });
  latestScope.current = { viewKey, frameElement, reviewZoom, keepReviewZoom };
  const showView = useCallback((next: ShownView) => {
    latestView.current = next;
    setShownView(next);
    const { viewKey: key, frameElement: element, keepReviewZoom: keep } = latestScope.current;
    shareZoom(keep, next.key === key && next.frame === element ? next.view.zoom : null);
  }, [shareZoom]);
  /** The member's view of this page in this frame, as last given (drawn, or under way). */
  const viewHere = useCallback((value: ShownView): View => {
    const { viewKey: key, frameElement: element, reviewZoom: zoom } = latestScope.current;
    return value.key === key && value.frame === element ? value.view : { ...FITTED, zoom };
  }, []);
  /** `paced`: who moves the plan, for a step of their gesture. */
  const updateView = useCallback((step: (value: ShownView) => ShownView, paced?: PlanGestureOwner) => {
    const next = step(live.waiting() ?? latestView.current);
    if (paced !== undefined) {
      live.step(next, paced);
      return;
    }
    live.drop();
    showView(next);
    // A drag still held goes on from the place given (a mark brought under the member's finger), never from where it began.
    const held = drag.current;
    if (held) drag.current = { ...held, origin: held.last, offset: viewHere(next).offset };
  }, [live, showView, viewHere]);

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
  /**
   * The member's own change of the view (a drag, the zoom's buttons, « Ajuster »): a move under way ends where it goes.
   * `paced`: the pointer whose drag this is a step of, drawn at the next frame (updateView).
   */
  const change = (next: (value: View) => View, adjusted?: boolean, paced?: PlanGestureOwner) => {
    moving.current?.cancel();
    movedAtRef.current = performance.now();
    updateView((state) => {
      const here = viewHere(state);
      return { key: viewKey, frame: frameElement, view: adjusted ? next(here) : keepBasis(next(here)), fittedByUser: adjusted };
    }, paced);
  };
  const bringMaxZoom = insets !== undefined ? BRING_MAX_ZOOM.workspace : BRING_MAX_ZOOM.pane;
  const zoomAt = useCallback((by: PlanGestureOwner, factor: number, anchor: PdfPoint, nextAnchor = anchor) => {
    updateView((state) => {
      const view = keepBasis(viewHere(state));
      const centre = contained ? view.basis ?? latestBasis.current : FITTED.offset;
      const zoom = zoomedBy(view.zoom, factor, PLAN_MAX_ZOOM);
      const ratio = zoom / view.zoom;
      return { key: viewKey, frame: frameElement, view: { ...view, zoom, offset: {
        x: nextAnchor.x - centre.x - (anchor.x - centre.x - view.offset.x) * ratio,
        y: nextAnchor.y - centre.y - (anchor.y - centre.y - view.offset.y) * ratio,
      } } };
    // The wheel and a pinch zoom by steps: one view per frame.
    }, by);
  }, [contained, frameElement, keepBasis, updateView, viewHere, viewKey]);
  const offset = useMemo(() => ({ x: current.offset.x + centreX, y: current.offset.y + centreY }), [current.offset, centreX, centreY]);
  // A page turned to is shown fitted, at the zoom the guided review shares: the pages drawn ahead are drawn for it.
  const turnScale = useCallback((size: PdfPageSize) => {
    const fit = contained && freeHeight > 0 && freeWidth > 0 ? Math.min(freeWidth / size.width, freeHeight / size.height)
      : frameWidth > 0 ? frameWidth / size.width : 0.25;
    return fit * reviewZoom;
  }, [contained, freeHeight, freeWidth, frameWidth, reviewZoom]);
  const reader = usePdfPage({ source, page: source ? page : null, scale, canvas, detailCanvas, spareCanvas, spareDetailCanvas, frame,
    offset, turnScale });
  const expectedAreaHash = view?.plan.planAreas?.length ? view.plan.contentSha256 : null;
  const hashPlan = reader.contentHash;
  const [areaCheck, setAreaCheck] = useState<{ hashPlan: typeof hashPlan; expected: string; matches: boolean } | null>(null);
  const planAreasVerified = Boolean(hashPlan && areaCheck?.hashPlan === hashPlan && areaCheck.expected === expectedAreaHash && areaCheck.matches);
  useEffect(() => {
    if (!hashPlan || !expectedAreaHash) return;
    let active = true;
    void hashPlan().then((value) => {
      if (active) setAreaCheck({ hashPlan, expected: expectedAreaHash, matches: value === expectedAreaHash });
    }, () => { if (active) setAreaCheck({ hashPlan, expected: expectedAreaHash, matches: false }); });
    return () => { active = false; };
  }, [expectedAreaHash, hashPlan]);
  // The page in its frame the view is of: another one ends a gesture (usePlanLiveView) and a press under way.
  const viewOf = useMemo(() => ({ viewKey, frameElement }), [viewKey, frameElement]);
  liveScope.current = {
    key: viewOf,
    frame: frameSize,
    page: pageSizeAtScaleOne,
    sheet: sheetElement,
    placed: { x: offset.x, y: offset.y, scale },
    // As the view is drawn below: its basis (or the one of the free area now), its zoom, its pan from the centred page.
    placementOf: (value) => {
      const here = viewHere(value);
      const at = here.basis ?? latestBasis.current;
      const shown = at.fit * here.zoom;
      const size = pageSizeAtScaleOne;
      return {
        x: here.offset.x + (contained && size ? at.x - (size.width * shown) / 2 : 0),
        y: here.offset.y + (contained && size ? at.y - (size.height * shown) / 2 : 0),
        scale: shown,
      };
    },
    commit: showView,
    onGesture: reader.holdBackground,
  };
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
      if (event.target instanceof Element && event.target.closest("[data-plan-mark-preview]")) return;
      const zooming = event.ctrlKey || event.metaKey;
      // Let the surrounding page scroll when the plan already fits.
      if (!zooming && (current.zoom <= 1 || event.buttons || drag.current)) return;
      event.preventDefault();
      // Two fingers hold the plan: the gesture is their pinch's until one lifts, and the wheel moves nothing meanwhile.
      if (touches.current.size === 2) return;
      moving.current?.cancel();
      movedAtRef.current = performance.now();
      if (zooming && event.deltaY === 0) return;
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
      const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const panBy = planWheelPan(event);
      zoomAt(BY_WHEEL, zooming ? planWheelStep(event.deltaY) : 1, point,
        zooming ? point : { x: point.x + panBy.x, y: point.y + panBy.y });
      // A wheel has no end of its own: its zoom is drawn once it rests.
      live.settleAfter(WHEEL_REST_MS, BY_WHEEL);
    };
    element.addEventListener("wheel", onWheel, { capture: true, passive: false });
    return () => element.removeEventListener("wheel", onWheel, { capture: true });
  }, [frameElement, live, zoomAt, current.zoom]);

  const pageCount = reader.pageCount ?? view?.plan.pageCount ?? null;
  const pageChoices = [...new Set([...pagesOfInterest, page])].sort((left, right) => left - right);
  const index = pageChoices.indexOf(page);
  const previous = scopedPages ? pageChoices[index - 1] : page > 1 ? page - 1 : undefined;
  const next = scopedPages ? pageChoices[index + 1] : pageCount !== null && page < pageCount ? page + 1 : undefined;
  const rendering = reader.loading || reader.rendering;
  const unavailable = view?.document.kind === "unavailable" ? ITEM_DETAIL_PLAN_UNAVAILABLE_LABELS[view.document.reason] : null;
  const failure = !onPage && currentFailure === "load_failed" && view?.document.kind === "attested"
    ? "Impossible d'ouvrir la copie d'origine de cette analyse."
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
  const owner = atelierPlan ?? toolView;
  const interacting = () => Boolean(drag.current || press.current || live.waiting() || touches.current.size ||
    !frameElement?.isConnected || frameElement.checkVisibility?.() === false);
  const toolFrame: TakeoffToolViews["atelierFrame"] | null = owner?.painted && !message && pageSizeAtScaleOne &&
    contained && freeWidth > 0 && freeHeight > 0 && scale > 0 && !selecting && !symbolsState.engaged ? {
    owner, lecture: "pdf", pendingDetail: reader.pendingDetail,
    position: planFrame(pageSizeAtScaleOne, liveBasis, offset, scale, current.zoom),
    move(target) {
      if (interacting()) return false;
      change(() => ({ zoom: target.zoom, offset: focusOffset(pageSizeAtScaleOne, liveBasis.fit, target, "centre") }), target.zoom === 1);
      return true;
    },
  } : null;

  const pageSize = reader.size;
  const centre = useCallback((point: PdfPoint) => {
    if (!pageSize || !(scale > 0)) return;
    moving.current?.cancel();
    movedAtRef.current = performance.now();
    // A workspace brings the point to the middle of what its panels leave free, not under a panel.
    // Into the middle of what the panels leave free now (a panel opened or resized since the view was set moves it), the
    // view's own basis kept to place the page.
    const target = insets !== undefined ? { x: latestBasis.current.x, y: latestBasis.current.y }
      : { x: frameSize.width / 2, y: frameSize.height / 2 };
    updateView((value) => {
      const here = value.key === viewKey && value.frame === frameElement;
      // At the zoom given last, which a step of a gesture still waiting for its frame may have changed since the page was
      // drawn: the page is placed for that zoom, as `bring` places it, never for the scale on screen.
      const view = keepBasis({ zoom: here ? value.view.zoom : reviewZoom, offset: FITTED.offset, basis: here ? value.view.basis : undefined });
      const at = view.basis ?? latestBasis.current;
      const given = at.fit * view.zoom;
      const shift = contained ? { x: at.x - (pageSize.width * given) / 2, y: at.y - (pageSize.height * given) / 2 } : { x: 0, y: 0 };
      return { key: viewKey, frame: frameElement, view: { ...view, offset: {
        x: target.x - point.x * pageSize.width * given - shift.x, y: target.y - point.y * pageSize.height * given - shift.y,
      } } };
    });
  }, [contained, frameElement, frameSize, insets, keepBasis, pageSize, reviewZoom, scale, updateView, viewKey]);
  // A programmatic move animates from where the page was (planMotion.ts); what it brought is outlined for a moment.
  const motion = useRef<PlanPlacement | null>(null);
  const [outlined, setOutlined] = useState<{ key: string; box: PlanBox; serial: number } | null>(null);
  const bring = useCallback((box: PlanBox, options: PlanBringOptions = {}) => {
    if (!pageSize || !(scale > 0)) return;
    // A newer navigation: an aim still waiting (ItemDetailPlanAim) gives way to it.
    movedAtRef.current = performance.now();
    const point = { x: (box.x0 + box.x1) / 2, y: (box.y0 + box.y1) / 2 };
    // From where the page is seen now: the place a move under way has reached (an animation, or the member's gesture), not
    // the place it was going to.
    const seenNow = live.placement();
    motion.current = (moving.current?.playState === "running" ? currentPlacement(sheetElement, scale) : null) ?? seenNow;
    if (options.outline) setOutlined((value) => ({ key: viewKey, box, serial: (value?.serial ?? 0) + 1 }));
    // Where the box is drawn now, against what the panels leave free: in sight and large enough, the scale stays.
    const drawnWidth = pageSize.width * seenNow.scale, drawnHeight = pageSize.height * seenNow.scale;
    const left = seenNow.x + box.x0 * drawnWidth, top = seenNow.y + box.y0 * drawnHeight;
    const right = seenNow.x + box.x1 * drawnWidth, bottom = seenNow.y + box.y1 * drawnHeight;
    const seen = insets !== undefined ? { x: free.left, y: free.top, width: freeWidth, height: freeHeight }
      : { x: 0, y: 0, width: frameSize.width, height: frameSize.height };
    const seenWell = left >= seen.x && top >= seen.y && right <= seen.x + seen.width && bottom <= seen.y + seen.height
      && Math.max(right - left, bottom - top) >= COMFORTABLE_PX;
    updateView((value) => {
      const here = value.key === viewKey && value.frame === frameElement;
      const view = keepBasis(here ? value.view : { ...FITTED, zoom: reviewZoom });
      const at = view.basis ?? latestBasis.current;
      // The free area the box is shown in: what the panels leave, or the whole frame.
      const area = insets !== undefined ? { width: freeWidth, height: freeHeight } : frameSize;
      // A bring chooses at most bringMaxZoom; a closer zoom the member chose (up to PLAN_MAX_ZOOM) stays with keepCloser.
      const reserved = options.reserve ?? { left: 0, bottom: 0 };
      const usable = { width: Math.max(1, area.width - reserved.left), height: Math.max(1, area.height - reserved.bottom) };
      const shownScale = broughtScale({ box, page: pageSize, area: usable, fitted: at.fit, ceiling: at.fit * bringMaxZoom,
        current: at.fit * view.zoom, keepCloser: options.keepCloser, keepCeiling: at.fit * PLAN_MAX_ZOOM, share: options.share });
      const zoom = options.zoomIfNeeded && seenWell ? view.zoom : zoomedBy(1, shownScale / at.fit, PLAN_MAX_ZOOM);
      const nextScale = at.fit * zoom;
      // As `centre`, at the scale the box is brought to: into the middle of the area free now (the panels may have opened
      // or moved since the view's basis was set), the page placed from that basis when the frame contains it.
      const live = latestBasis.current;
      const target = insets !== undefined ? { x: live.x, y: live.y } : { x: frameSize.width / 2, y: frameSize.height / 2 };
      const shift = contained ? { x: at.x - (pageSize.width * nextScale) / 2, y: at.y - (pageSize.height * nextScale) / 2 } : { x: 0, y: 0 };
      return { key: viewKey, frame: frameElement, view: { ...view, zoom, offset: {
        x: target.x + reserved.left / 2 - point.x * pageSize.width * nextScale - shift.x,
        y: target.y - reserved.bottom / 2 - point.y * pageSize.height * nextScale - shift.y,
      } } };
    });
  }, [contained, frameElement, frameSize, free.left, free.top, freeHeight, freeWidth, insets, keepBasis, bringMaxZoom, live, pageSize,
    reviewZoom, scale, sheetElement, updateView, viewKey]);
  useEffect(() => {
    if (!outlined) return;
    const timer = window.setTimeout(() => setOutlined((value) => (value === outlined ? null : value)), PLAN_BRING.outlineMs);
    return () => window.clearTimeout(timer);
  }, [outlined]);
  // A box to bring once its page is shown and drawn: the caller turns the page, the plan brings it when it is there.
  // Asked for the document shown: another plan or reading shown meanwhile drops it.
  const sourceKey = source?.key ?? null;
  // `asked`: when it was asked. A move or a bring made since (the member's, or a newer navigation) wins: it is dropped.
  const [awaited, setAwaited] = useState<{ source: string | null; page: number; box: PlanBox; options: PlanBringOptions; asked: number } | null>(null);
  const bringOn = useCallback((onPage: number, box: PlanBox, options: PlanBringOptions = {}) =>
    setAwaited({ source: sourceKey, page: onPage, box, options, asked: performance.now() }), [sourceKey]);
  useEffect(() => {
    if (!awaited) return;
    if (awaited.source !== sourceKey || movedAtRef.current > awaited.asked) {
      setAwaited(null);
      return;
    }
    if (awaited.page !== page || !reader.painted || !pageSize || !(scale > 0)) return;
    setAwaited(null);
    bring(awaited.box, awaited.options);
  }, [awaited, bring, page, pageSize, reader.painted, scale, sourceKey]);
  const { painted } = reader;
  const attestedAnswerId = view?.document.kind === "attested" ? view.reading?.answer?.answerId : undefined;
  // The canvas the page is drawn on now (usePdfPage swaps two when a zoom is drawn), read when the symbols' review needs it.
  const { drawnCanvas } = reader;
  const drawing = useMemo(() => attestedAnswerId ? { answerId: attestedAnswerId, canvas: drawnCanvas as RefObject<HTMLCanvasElement | null> }
    : undefined, [attestedAnswerId, drawnCanvas]);
  const { pdfPage, optionalContent, pdfDocument } = reader;
  const strokesForPage = useMemo(() => createShownPageStrokesReader(optionalContent), [optionalContent]);
  const drawnStrokes = useMemo(() => pdfPage && pdfDocument ? strokesForPage(pdfPage, pdfDocument) : undefined, [pdfPage, pdfDocument, strokesForPage]);
  const printedLabels = useMemo(() => pdfPage ? shownPageLabelsReader(pdfPage, optionalContent) : undefined, [pdfPage, optionalContent]);
  // Pins the fitted view (its basis) once, so that later changes of what the panels leave free do not move the plan.
  const latestChange = useRef(change);
  latestChange.current = change;
  const hold = useCallback(() => latestChange.current((value) => value), []);
  const pinchAt = useRef(-Infinity);
  const pinchedSince = useCallback((t: number) => pinchAt.current >= t, []);
  const attestedJobId = view?.document.kind === "attested" ? view.reading?.jobId ?? knownJobId : undefined;
  const attestedFileId = view?.document.kind === "attested" ? view.plan.planFileId : null;
  const attested = useMemo(() => attestedJobId && attestedFileId ? { jobId: attestedJobId, planFileId: attestedFileId } : undefined,
    [attestedJobId, attestedFileId]);
  const freeX = insets !== undefined ? free.left : 0, freeY = insets !== undefined ? free.top : 0;
  const freeW = insets !== undefined ? freeWidth : frameSize.width, freeH = insets !== undefined ? freeHeight : frameSize.height;
  const freeArea = useMemo(() => ({ x: freeX, y: freeY, width: freeW, height: freeH }), [freeX, freeY, freeW, freeH]);
  // Written as the view is drawn, before what lays over it, so that what reads it while drawing reads this view.
  const latestFrame = useRef<ItemDetailPageFrame | null>(null);
  // While the member moves the plan, the frame drawn last at the place the gesture has reached (a tap, a tool's pointer).
  const latest = useCallback(() => {
    const drawn = latestFrame.current!;
    if (live.waiting() === null) return drawn;
    const at = live.placement();
    return at.scale === drawn.scale && at.x === drawn.offset.x && at.y === drawn.offset.y ? drawn
      : { ...drawn, scale: at.scale, offset: { x: at.x, y: at.y } };
  }, [live]);
  const pageFrame = useMemo<ItemDetailPageFrame | null>(() => (pageSize && scale > 0 && !currentFailure
    ? { page, size: pageSize, geometry: reader.geometry, scale, offset, frame: frameSize, centre, painted, drawing, fittedByUser, movedAt, drawnStrokes,
      printedLabels, hold, pinchedSince, attested, bring, bringOn, free: freeArea, overlay: overlayElement, listenTaps, symbols, latest, leaveSelection: selecting ? leaveSelection : undefined } : null),
  [centre, offset, fittedByUser, movedAt, frameSize, page, pageSize, painted, drawing, currentFailure, reader.geometry, scale, drawnStrokes, printedLabels, hold,
    pinchedSince, attested, bring, bringOn, freeArea, overlayElement, listenTaps, symbols, latest, selecting, leaveSelection]);
  if (pageFrame) latestFrame.current = pageFrame;
  // A pen on the plan, and when it last lifted: a touch then is the palm resting beside it (the shared arbitration's rule).
  const penDown = useRef(false);
  const penLiftedAt = useRef(-Infinity);
  /** Where the member left the page, drawn or waiting for the next frame: a drag starts from there. */
  const givenOffset = () => viewHere(live.waiting() ?? latestView.current).offset;
  // A middle press is the member's own move of the view, as a drag is: an answer or an aim that comes later keeps it.
  const pan = usePlanPan((event) => {
    movedAtRef.current = performance.now();
    tapPress.current = null;
    const at = { x: event.clientX, y: event.clientY };
    drag.current = { pointerId: event.pointerId, origin: at, last: at, offset: givenOffset(), moved: true };
  });
  // Another page or frame, or the frame resized: a press under way is no longer the plan's (its moves would move the page
  // from where it was laid before, its release tap it). Its gesture ends where it went (dropped with another page).
  useLayoutEffect(() => {
    if (!drag.current && !press.current && touches.current.size === 0) return;
    drag.current = null;
    press.current = null;
    tapPress.current = null;
    pinch.current = null;
    touches.current.clear();
    suppressClick.current = true;
    live.settle();
  }, [live, viewOf, frameSize.width, frameSize.height]);
  /** A tap at a point of the screen, given to the listener as a point of the page. The pointer arbitration calls it too. */
  function tapAt(client: PdfPoint, pointer: PlanPointer) {
    const listener = directedTap.current ?? selectionTap.current ?? tapListener.current;
    const bounds = frameElement?.getBoundingClientRect();
    // Where the page is seen: a zoom of the wheel still at rest's edge is where the member sees it, not drawn yet.
    const seen = live.placement();
    if (!listener || !bounds || !pageSize || !(seen.scale > 0)) return;
    const width = pageSize.width * seen.scale, height = pageSize.height * seen.scale;
    listener.tap({ pointer, tolerance: TAP_REACH_PX / width,
      point: { x: (client.x - bounds.left - seen.x) / width, y: (client.y - bounds.top - seen.y) / height } });
  }
  function takePlanClick(event: ReactMouseEvent<HTMLDivElement>) {
    const started = tapPress.current;
    tapPress.current = null;
    if (!started?.idle || suppressClick.current || event.defaultPrevented) return false;
    const control = event.target instanceof Element ? event.target.closest(NOT_THE_PLAN) : null;
    // A directed A/B pick owns the point even if a personal note covers it.
    if (control && event.currentTarget.contains(control) && !(directedTap.current && control.hasAttribute("data-plan-note"))) return false;
    tapAt({ x: event.clientX, y: event.clientY }, started.pointer);
    return true;
  }
  // Touches stay in client coordinates. Only a pinch needs the frame origin, fixed while its sheet moves.
  // A resize or page change already ends the gesture above. An ancestor scroll can move the frame itself.
  const pinchOrigin = useRef<DOMRect | null>(null);
  useEffect(() => {
    const invalidate = () => { pinchOrigin.current = null; };
    window.addEventListener("scroll", invalidate, true);
    return () => window.removeEventListener("scroll", invalidate, true);
  }, []);
  function currentPinch(element: HTMLElement): Pinch | null {
    const [first, second] = touches.current.values();
    if (!first || !second) return null;
    const distance = Math.hypot(first.x - second.x, first.y - second.y);
    const origin = pinchOrigin.current ??= element.getBoundingClientRect();
    return distance > 0 ? { distance, midpoint: {
      x: (first.x + second.x) / 2 - origin.left, y: (first.y + second.y) / 2 - origin.top,
    } } : null;
  }
  function endPointer(event: ReactPointerEvent<HTMLDivElement>) {
    pan.release(event.pointerId);
    const pinched = touches.current.size === 2 && touches.current.has(event.pointerId);
    touches.current.delete(event.pointerId);
    if (pinched) {
      // One finger of a pinch lifts: the one left on the plan goes on panning from where it is, as the shared arbitration
      // does (plan-pointer-arbitration.ts); the gesture is theirs and ends when it lifts.
      pinch.current = null;
      const [[rest, at]] = touches.current.entries();
      drag.current = { pointerId: rest, origin: at, last: at, offset: givenOffset(), moved: true };
      live.handOver(BY_PINCH, byPointer(rest));
      live.handOver(byPointer(event.pointerId), byPointer(rest));
    } else {
      // Only the input that moves the plan ends its gesture: a palm's lift beside a pen's drag ends nothing.
      live.settle(byPointer(event.pointerId));
      if (drag.current?.pointerId === event.pointerId) drag.current = null;
    }
    if (press.current?.pointerId === event.pointerId) press.current = null;
  }
  const pointer = {
    onPointerDownCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.target instanceof Element && event.target.closest("[data-plan-mark-preview]")) return;
      if (event.pointerType === "pen") penDown.current = true;
      // A palm beside a pen moves nothing and reaches no tool: a touch while the pen is down, just after it lifted, or
      // wider than a fingertip once a pen is in use.
      if (event.pointerType === "touch" && (penDown.current || event.timeStamp - penLiftedAt.current < PALM_AFTER_PEN_MS
        || (penLiftedAt.current > -Infinity && Math.max(event.width || 1, event.height || 1) > PALM_CONTACT_PX))) {
        event.stopPropagation();
        return;
      }
      // The member takes the plan: a move under way ends where it goes.
      moving.current?.cancel();
      // The middle button pans whatever the tool: no tool, no tap sees it.
      if (pan.frame.onPointerDownCapture(event)) return;
      if (event.button !== 0) return;
      if (event.isPrimary && touches.current.size === 0) {
        suppressClick.current = false;
        if (event.target instanceof Element) press.current = { pointerId: event.pointerId, target: event.target };
        tapPress.current = { pointerId: event.pointerId, pointer: planPointer(event.pointerType),
          idle: (directedTap.current ?? selectionTap.current ?? tapListener.current)?.idle() ?? false };
      } else tapPress.current = null;
      if (insets !== undefined && event.pointerType === "touch") {
        if (touches.current.size === 2) { event.stopPropagation(); return; }
        // The first touch still reaches any drawing tool. A second touch transfers both pointers to the plan.
        touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (touches.current.size === 2) {
          event.stopPropagation();
          pinchAt.current = event.timeStamp;
          drag.current = null;
          suppressClick.current = true;
          pinchOrigin.current = null;
          pinch.current = currentPinch(event.currentTarget);
          // The pinch takes over the first finger's drag at once: whichever finger lifts first, the gesture goes on with
          // the other, and ends when it lifts.
          for (const id of touches.current.keys()) {
            captureOn(event.currentTarget, id);
            live.handOver(byPointer(id), BY_PINCH);
          }
        }
      }
    },
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || event.isPrimary === false) return;
      const at = { x: event.clientX, y: event.clientY };
      drag.current = { pointerId: event.pointerId, origin: at, last: at, offset: givenOffset(), moved: false };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (touches.current.has(event.pointerId)) {
        touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
        if (touches.current.size === 2) {
          pinchAt.current = event.timeStamp;
          const previous = pinch.current;
          const next = currentPinch(event.currentTarget);
          pinch.current = next;
          movedAtRef.current = performance.now();
          if (previous && next) zoomAt(BY_PINCH, next.distance / previous.distance, previous.midpoint, next.midpoint);
          return;
        }
      }
      const start = drag.current;
      if (!start || start.pointerId !== event.pointerId) return;
      start.last = { x: event.clientX, y: event.clientY };
      const x = event.clientX - start.origin.x, y = event.clientY - start.origin.y;
      if (!start.moved) {
        if (Math.hypot(x, y) < PLAN_POINTER_SLOP[planPointer(event.pointerType)]) return;
        start.moved = true;
        suppressClick.current = true;
        captureOn(event.currentTarget, event.pointerId);
        // A finger has no grabbing cursor. Capturing it suffices, without redrawing the workspace.
        if (event.pointerType !== "touch") pan.grab(event.pointerId);
      }
      change((value) => ({ ...value, offset: { x: start.offset.x + x, y: start.offset.y + y } }), undefined, byPointer(start.pointerId));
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
    onPointerEnter: pan.frame.onPointerEnter,
    onPointerLeave: (event: ReactPointerEvent<HTMLDivElement>) => {
      pan.frame.onPointerLeave();
      if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) endPointer(event);
    },
    onLostPointerCapture: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.target === event.currentTarget) endPointer(event);
    },
    onMouseDownCapture: pan.frame.onMouseDownCapture,
    onAuxClickCapture: pan.frame.onAuxClickCapture,
    onClickCapture: (event: ReactMouseEvent<HTMLDivElement>) => {
      pan.frame.onClickCapture(event);
      if (event.defaultPrevented || event.detail === 0) return;
      if (suppressClick.current) {
        event.preventDefault();
        event.stopPropagation();
      } else if (directedTap.current && takePlanClick(event)) {
        // When designating A or B, the hit area of an already drawn trace is part of the plan.
        event.stopPropagation();
      }
    },
    // In ordinary selection mode each mark gets its click before the underlying plan.
    onClick: takePlanClick,
  };

  // Where a workspace fits and centres the plan, in the frame's coordinates: what its floating parts leave free.
  const fitArea = insets !== undefined ? { x: free.left, y: free.top, width: freeWidth, height: freeHeight } : null;
  return {
    resolution, view, page, pageCount, pageChoices, pagesOfInterest, previous, next, onPage, rendering, message, unavailable,
    owner, toolFrame, interacting,
    pdfPage, optionalContent, contentHash: reader.contentHash, borrowText: reader.borrowText,
    canvas, detailCanvas, frame, title, offset, pageFrame, pointer, fitArea, bringOn, planAreasVerified, selecting, setSelecting,
    planAreasWrongCopy: Boolean(hashPlan && areaCheck?.hashPlan === hashPlan && areaCheck.expected === expectedAreaHash && !areaCheck.matches),
    /** The plan is being panned (a drag past its slop, or the middle button held): the frame shows the grabbing hand. */
    panning: pan.panning,
    /** What was just brought into view, outlined for a moment (ItemDetailPlanFrame draws it). */
    outlined: outlined?.key === viewKey ? outlined : null,
    /** The page's placement and the move to animate to it, read by ItemDetailPlanFrame once laid out. */
    placement: { x: offset.x, y: offset.y, scale, motion, moving, sheet: sheetElement },
    /** When the view was last moved on the member's word: moved by them, or brought (`bring`) or centred where they asked. */
    movedAt,
    /** Callback refs of the frame, its canvases and its overlay (ItemDetailPlanFrame): the hook follows the elements given. */
    attach: { frame: attachFrame, canvas: attachCanvas, spareCanvas: attachSpareCanvas, detailCanvas: attachDetailCanvas,
      spareDetailCanvas: attachSpareDetailCanvas, overlay: attachOverlay, barSlot: attachBarSlot, sheet: attachSheet },
    /** « Symboles identiques » for the toolbar: whether it runs on this plan, whether it is engaged, and the press. */
    symbolTool: { ...symbolsState, engaged: !selecting && symbolsState.engaged, toggle: () => setSymbolToggles((count) => count + 1) },
    /** The zoom shown over the fitted sheet, as drawn: a gesture's (the wheel, a pinch) once it ends (usePlanLiveView). */
    zoom: current.zoom,
    zoomOut: () => change((value) => ({ ...value, zoom: zoomedBy(value.zoom, 1 / 1.25, PLAN_MAX_ZOOM) })),
    zoomReset: () => change((value) => ({ ...value, zoom: 1 })),
    zoomIn: () => change((value) => ({ ...value, zoom: zoomedBy(value.zoom, 1.25, PLAN_MAX_ZOOM) })),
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
  const { view, page, pageFrame, fitArea, placement, outlined } = plan;
  const label = view ? `${view.plan.name}, page ${page}` : undefined;
  const mark = usePlanMarkView(plan.owner, plan, pageFrame, plan.selecting || plan.symbolTool.engaged, plan.interacting);
  useTakeoffToolView("atelierFrame", mark.editing ? null : plan.toolFrame);
  // Once the page is laid out where a bring put it, it moves there from where it was (planMotion.ts).
  useLayoutEffect(() => {
    const from = placement.motion.current;
    if (!from) return;
    placement.motion.current = null;
    placement.moving.current?.cancel();
    placement.moving.current = animatePlanMove(placement.sheet, from, placement);
  }, [placement]);
  return (
    <div ref={plan.attach.frame} data-testid="poste-detail-plan" data-plan-search-scope="" data-symbol-tool={plan.symbolTool.engaged ? "" : undefined}
      className={cn("relative min-h-[20rem] flex-1 cursor-grab overflow-hidden active:cursor-grabbing", fitArea && "touch-none",
        // A tool that waits for a tap shows the cross where the pointer is precise; a pan under way, the grabbing hand.
        plan.selecting && !plan.panning && "cursor-default",
        plan.symbolTool.engaged && !plan.panning && "pointer-fine:cursor-crosshair pointer-fine:active:cursor-crosshair",
        plan.panning && "cursor-grabbing", className)}
      {...plan.pointer}>
      {/* Where the plan is fitted and a mark is brought: the part of the frame the floating panels leave free, read as the
          atelier's plan exposes its own. */}
      {fitArea ? <span data-workshop-fit-area="" aria-hidden="true" className="pointer-events-none absolute"
        style={{ left: fitArea.x, top: fitArea.y, width: fitArea.width, height: fitArea.height }} /> : null}
      {/* The sheet's transform is the plan's hook's (usePlanLiveView): its pan, and a gesture's zoom about its corner. */}
      <div ref={plan.attach.sheet} className="absolute left-0 top-0 origin-top-left">
        {/* The page and its spare, which a zoom is drawn on before they swap (usePdfPage): one shown at a time. */}
        <canvas ref={plan.attach.canvas} aria-label={label} role="img" className="block bg-paper shadow-sm" />
        <canvas ref={plan.attach.spareCanvas} hidden aria-label={label} role="img" className="block bg-paper shadow-sm" />
        <canvas ref={plan.attach.detailCanvas} hidden aria-hidden className="pointer-events-none absolute" />
        <canvas ref={plan.attach.spareDetailCanvas} hidden aria-hidden className="pointer-events-none absolute" />
        {layer && pageFrame ? layer(pageFrame) : null}
        {outlined && pageFrame ? <PlanBroughtOutline key={outlined.serial} box={outlined.box}
          page={{ width: pageFrame.size.width * pageFrame.scale, height: pageFrame.size.height * pageFrame.scale }} /> : null}
        {mark.drawing}
      </div>
      {/* What a layer keeps in place over the plan (pageFrame.overlay): it takes the pointer only where it draws. */}
      <div ref={plan.attach.overlay} data-plan-overlay="" className="pointer-events-none absolute inset-0 z-10" />
      {mark.controls}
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
          {view.plan.name}{view.plan.generation ? ` - génération ${view.plan.generation}` : ""}
          {view.reading?.finishedAt && READ_TO_THE_END.has(view.reading.status)
            ? ` - lu le ${formatItemDetailDate(view.reading.finishedAt)}` : ""}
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
      <div data-pdf-tools className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-surface px-4 py-2">
        <span ref={plan.title} tabIndex={-1} className="min-w-0 truncate text-sm font-medium text-foreground" title={view?.plan.name}>
          {view?.plan.name ?? (resolution.state === "loading" ? "Plan…" : "Plan")}
        </span>
        <ItemDetailPlanPages plan={plan} />
        <div role="toolbar" aria-label="Zoom du plan" className="ml-auto flex min-w-0 flex-wrap items-center gap-1">
          <Button size="icon-xs" variant="outline" aria-label="Zoom arrière" onClick={plan.zoomOut}>
            <Minus className="size-4" />
          </Button>
          <Button size="xs" variant="outline" className="tabular-nums" aria-label={planZoomWords(plan.zoom).name}
            onClick={plan.zoomReset}>{planZoomWords(plan.zoom).shown}</Button>
          <Button size="icon-xs" variant="outline" aria-label="Zoom avant" onClick={plan.zoomIn}>
            <Plus className="size-4" />
          </Button>
          <Button size="xs" variant="ghost" onClick={plan.fit}><Maximize2 className="mr-1 size-4" />Ajuster</Button>
          <PlanAnnotationButton owner={plan.owner} />
          {plan.symbolTool.available ? <Button size="xs" variant={plan.symbolTool.engaged ? "primary" : "ghost"}
            className="pointer-coarse:min-h-11 pointer-coarse:min-w-11" aria-pressed={plan.symbolTool.engaged}
            aria-keyshortcuts={SYMBOL_TOOL_KEY} onClick={plan.symbolTool.toggle}>
            <Shapes className="mr-1 size-4" aria-hidden="true" />Symboles identiques
          </Button> : null}
          {tools}
          {options.fitFrame ? <span className="ml-1 size-4 shrink-0">
            {rendering ? <Spinner aria-label="Rendu du plan" className="size-4" /> : null}
          </span> : rendering ? <Spinner aria-label="Rendu du plan" className="ml-1 size-4" /> : null}
        </div>
      </div>
      {requestedMissing ? (
        <p role="status" className="shrink-0 border-b border-border bg-warning-light px-4 py-2 text-xs">
          La page demandée n&apos;existe pas sur ce plan : la première page est affichée.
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
