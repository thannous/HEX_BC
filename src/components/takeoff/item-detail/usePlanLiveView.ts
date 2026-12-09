"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import type { PlanPlacement } from "./planMotion";

/** The wheel at rest this long ends its zoom: the view is drawn then, once. */
export const WHEEL_REST_MS = 140;
/**
 * What a layer over the page draws around the frame, in frames on each side: a gesture shows it before the view is drawn
 * again. A gesture that goes past it draws the view once (see PlanLiveScope.frame).
 */
export const PLAN_DRAWN_AROUND = 1;

/** The frame grown by PLAN_DRAWN_AROUND frames on each side, with the page's offset in it: what a layer culls against. */
export function planDrawnArea({ frame, offset }: { frame: { width: number; height: number }; offset: { x: number; y: number } }) {
  const x = frame.width * PLAN_DRAWN_AROUND, y = frame.height * PLAN_DRAWN_AROUND;
  return { frame: { width: frame.width + 2 * x, height: frame.height + 2 * y }, offset: { x: offset.x + x, y: offset.y + y } };
}

/** A part of the page in fractions of its width and height. */
type PlanArea = { x0: number; y0: number; x1: number; y1: number };

/**
 * The attribute by which a layer of the sheet that drew only part of what lies around the frame (a ceiling of what it
 * draws) says where what it left out begins: "x0 y0 x1 y1", in fractions of the page. A gesture that shows the page past
 * it draws its view then, once (see planNearest).
 */
const DRAWN_ATTRIBUTE = "data-plan-drawn";

/**
 * Of the points a layer may draw around the frame (planDrawnArea), the `room` closest to the part shown, the distance taken
 * in frames along the farther axis. When some are left out, `drawn` is the area within the first one's distance, given to
 * the layer's element as `data-plan-drawn`: a gesture that reaches it draws the view again, and the layer draws them. A
 * layer whose ceiling is reached in the part shown gives those it left out there, with no room: `drawn` is then about the
 * part shown, and a pan that shows more of the page draws the view again.
 */
export function planNearest<T extends { x: number; y: number }>(points: readonly T[], { frame, offset, scale, size }: {
  frame: { width: number; height: number }; offset: { x: number; y: number }; scale: number; size: { width: number; height: number };
}, room: number): { kept: readonly T[]; drawn?: string } {
  const width = size.width * scale, height = size.height * scale;
  const kept = Math.max(0, room);
  if (points.length <= kept || !(width > 0) || !(height > 0) || !(frame.width > 0) || !(frame.height > 0)) {
    return { kept: points.slice(0, kept) };
  }
  // The part shown, in fractions of the page (past its edges when the page is not wholly in the frame).
  const shown = { x0: -offset.x / width, y0: -offset.y / height, x1: (frame.width - offset.x) / width, y1: (frame.height - offset.y) / height };
  const spanX = shown.x1 - shown.x0, spanY = shown.y1 - shown.y0;
  const distance = ({ x, y }: T) => Math.max(Math.max(0, shown.x0 - x, x - shown.x1) / spanX, Math.max(0, shown.y0 - y, y - shown.y1) / spanY);
  const within = (reach: number) =>
    [shown.x0 - reach * spanX, shown.y0 - reach * spanY, shown.x1 + reach * spanX, shown.y1 + reach * spanY].join(" ");
  // No room: only the closest point left out counts, and nothing is sorted.
  if (kept === 0) return { kept: [], drawn: within(points.reduce((closest, point) => Math.min(closest, distance(point)), Infinity)) };
  const nearest = points.map((point) => ({ point, distance: distance(point) })).sort((left, right) => left.distance - right.distance);
  return { kept: nearest.slice(0, kept).map(({ point }) => point), drawn: within(nearest[kept]!.distance) };
}

/** What the layers of the sheet drew all of (planNearest), together: null when none left anything out. */
function drawnByLayers(sheet: HTMLElement): PlanArea | null {
  let area: PlanArea | null = null;
  for (const element of sheet.querySelectorAll(`[${DRAWN_ATTRIBUTE}]`)) {
    const [x0, y0, x1, y1] = (element.getAttribute(DRAWN_ATTRIBUTE) ?? "").split(" ").map(Number);
    if (![x0, y0, x1, y1].every(Number.isFinite)) continue;
    area = area ? { x0: Math.max(area.x0, x0!), y0: Math.max(area.y0, y0!), x1: Math.min(area.x1, x1!), y1: Math.min(area.y1, y1!) }
      : { x0: x0!, y0: y0!, x1: x1!, y1: y1! };
  }
  return area;
}

/**
 * Who moves the plan: a pointer (`pointer:<id>`), the fingers of a pinch, the wheel. Only the owner of a gesture ends it;
 * another that takes it over carries on from where it is.
 */
export type PlanGestureOwner = string;

// Without animation frames (a document not rendered), each step is laid at once.
const requestFrame = (callback: () => void) => typeof requestAnimationFrame === "function" ? requestAnimationFrame(callback) : null;
const cancelFrame = (request: number) => { if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(request); };

/** What the live view reads of the screen as it was drawn last, written by its host at each render. */
export type PlanLiveScope<V> = {
  /** The sheet that holds the page and what is laid over it (the transform's element). */
  sheet: HTMLElement | null;
  /** Where the screen drew the page last: a live view's zoom is a scale of the page drawn at this scale. */
  placed: PlanPlacement;
  /** Where a view lays the page. */
  placementOf: (view: V) => PlanPlacement;
  /** Draws a view: the screen's update. */
  commit: (view: V) => void;
  /** A gesture starts (true) or ends (false): what works in the background waits meanwhile. */
  onGesture?: (moving: boolean) => void;
  /**
   * The frame's size and the page's at scale 1. The layers draw around the frame (planDrawnArea): a gesture that shows the
   * page past what they drew draws its view then, once, and goes on.
   */
  frame?: { width: number; height: number };
  page?: { width: number; height: number } | null;
  /** What the view is of (a page in a frame): another one ends a gesture under way, its view dropped. */
  key?: unknown;
};

export type PlanLiveView<V> = {
  /** The view a gesture under way has reached, not drawn yet; null between gestures. */
  waiting: () => V | null;
  /** Where the page is seen now: the gesture's view, or the one drawn. */
  placement: () => PlanPlacement;
  /**
   * A step of a gesture: laid on the sheet at once after a quiet frame, else at the next animation frame. A step of another
   * owner takes the gesture over (a pointer after the wheel: the wheel's rest no longer ends it).
   */
  step: (view: V, owner: PlanGestureOwner) => void;
  /** The gesture ends: its view is drawn, once. Given an owner, only when it owns the gesture. */
  settle: (owner?: PlanGestureOwner) => void;
  /** The gesture ends unless another step comes within `ms` (the wheel). */
  settleAfter: (ms: number, owner: PlanGestureOwner) => void;
  /** The gesture passes from one owner to another (a pinch to the finger left on the plan). */
  handOver: (from: PlanGestureOwner, to: PlanGestureOwner) => void;
  /** Another change of the view, started from the gesture's, replaces it: nothing waits any more. */
  drop: () => void;
};

const translate = ({ x, y }: PlanPlacement) => `translate(${x}px, ${y}px)`;

/**
 * Whether `at` shows a part of the page outside what was drawn around the frame at `placed` (planDrawnArea), or outside
 * what the layers drew all of (`layers`, planNearest).
 */
function beyondDrawn(placed: PlanPlacement, at: PlanPlacement, frame: { width: number; height: number },
  page: { width: number; height: number }, layers: PlanArea | null) {
  if (!(placed.scale > 0) || !(at.scale > 0)) return false;
  // A span of the frame, in points of the page, within the page.
  const span = (offset: number, scale: number, from: number, to: number, size: number) =>
    [Math.max(0, (from - offset) / scale), Math.min(size, (to - offset) / scale)] as const;
  const beyond = (axis: "x" | "y", side: "width" | "height", [low, high]: readonly [number, number]) => {
    const [seen0, seen1] = span(at[axis], at.scale, 0, frame[side], page[side]);
    if (!(seen1 > seen0)) return false;
    const around = frame[side] * PLAN_DRAWN_AROUND;
    const [drawn0, drawn1] = span(placed[axis], placed.scale, -around, frame[side] + around, page[side]);
    const pixel = 1 / at.scale;
    return seen0 < Math.max(drawn0, low * page[side]) - pixel || seen1 > Math.min(drawn1, high * page[side]) + pixel;
  };
  return beyond("x", "width", layers ? [layers.x0, layers.x1] : [-Infinity, Infinity])
    || beyond("y", "height", layers ? [layers.y0, layers.y1] : [-Infinity, Infinity]);
}

/**
 * The view of a plan while the member moves it (a drag, a pinch, the wheel), kept outside React: each step is laid on the
 * sheet's transform, at most once per animation frame (its pan, and its zoom as a scale of the page drawn at the view
 * drawn last, about the page's corner); the screen is drawn again once, when the gesture ends (the pointer lifts or loses
 * its capture, the wheel rests). A plan of thousands of marks followed the finger at the pace React redrew them all.
 *
 * The host owns the sheet's transform through this hook: after each render, the sheet is laid where the screen drew it,
 * or where the gesture still under way has it. A gesture is ended by the input that owns it (a palm's lift, or the wheel's
 * rest after a pointer took over, ends nothing), and dropped when the view is of another page or frame.
 */
export function usePlanLiveView<V>(scope: RefObject<PlanLiveScope<V> | null>): PlanLiveView<V> {
  const waiting = useRef<V | null>(null);
  const frame = useRef<number | null>(null);
  /** A step came while a frame was awaited: it is laid at that frame. */
  const dirty = useRef(false);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moving = useRef(false);
  const owner = useRef<PlanGestureOwner | null>(null);
  /** The view was drawn during the gesture and the screen has not laid it yet: no other is drawn meanwhile. */
  const drawing = useRef(false);
  const laidKey = useRef<{ key: unknown } | null>(null);
  /** What the layers drew all of at the view drawn last (planNearest), read after each render. */
  const layersDrew = useRef<PlanArea | null>(null);

  const live = useMemo<PlanLiveView<V>>(() => {
    const lay = () => {
      const view = waiting.current;
      const current = scope.current;
      if (view === null || !current?.sheet || !(current.placed.scale > 0)) return;
      const at = current.placementOf(view);
      current.sheet.style.transform = `${translate(at)} scale(${at.scale / current.placed.scale})`;
      // Past what the layers drew around the frame: the view is drawn now, once, and the gesture goes on from it.
      if (!drawing.current && current.frame && current.page
        && beyondDrawn(current.placed, at, current.frame, current.page, layersDrew.current)) {
        drawing.current = true;
        waiting.current = null;
        current.commit(view);
      }
    };
    const tick = () => {
      frame.current = null;
      if (!dirty.current) return;
      dirty.current = false;
      lay();
      frame.current = requestFrame(tick);
    };
    const end = () => {
      if (rest.current !== null) clearTimeout(rest.current);
      rest.current = null;
      if (frame.current !== null) cancelFrame(frame.current);
      frame.current = null;
      dirty.current = false;
      owner.current = null;
      if (!moving.current) return;
      moving.current = false;
      scope.current?.onGesture?.(false);
    };
    /** The sheet where the screen drew it, as a quiet sheet is (no layer of its own kept for the gesture). */
    const rested = () => {
      const current = scope.current;
      if (!current?.sheet) return;
      current.sheet.style.transform = translate(current.placed);
      current.sheet.style.willChange = "";
    };
    const settle = (by?: PlanGestureOwner) => {
      if (by !== undefined && by !== owner.current) return;
      const view = waiting.current;
      end();
      waiting.current = null;
      if (view !== null) scope.current?.commit(view);
      else rested();
    };
    return {
      waiting: () => waiting.current,
      placement: () => {
        const current = scope.current;
        const view = waiting.current;
        return view !== null && current ? current.placementOf(view) : current?.placed ?? { x: 0, y: 0, scale: 0 };
      },
      step: (view, by) => {
        waiting.current = view;
        if (by !== owner.current) {
          // Another input takes the gesture over: the wheel's rest no longer ends it.
          if (rest.current !== null) clearTimeout(rest.current);
          rest.current = null;
          owner.current = by;
        }
        if (!moving.current) {
          moving.current = true;
          if (scope.current?.sheet) scope.current.sheet.style.willChange = "transform";
          scope.current?.onGesture?.(true);
        }
        if (frame.current !== null) {
          dirty.current = true;
          return;
        }
        lay();
        frame.current = requestFrame(tick);
      },
      settle,
      settleAfter: (ms, by) => {
        if (rest.current !== null) clearTimeout(rest.current);
        rest.current = setTimeout(() => settle(by), ms);
      },
      handOver: (from, to) => {
        if (owner.current === from) owner.current = to;
      },
      drop: () => {
        end();
        waiting.current = null;
      },
    };
  }, [scope]);

  // After each render: the sheet where the screen drew it, or where the gesture under way has it. A gesture on another page
  // or frame than the one it moved is dropped.
  useLayoutEffect(() => {
    const current = scope.current;
    drawing.current = false;
    if (current && laidKey.current?.key !== current.key) {
      if (laidKey.current) live.drop();
      laidKey.current = { key: current.key };
    }
    if (!current?.sheet) return;
    layersDrew.current = drawnByLayers(current.sheet);
    if (waiting.current !== null) {
      const at = current.placementOf(waiting.current);
      current.sheet.style.transform = `${translate(at)} scale(${current.placed.scale > 0 ? at.scale / current.placed.scale : 1})`;
      return;
    }
    current.sheet.style.transform = translate(current.placed);
    current.sheet.style.willChange = "";
  });
  useEffect(() => () => {
    if (rest.current !== null) clearTimeout(rest.current);
    if (frame.current !== null) cancelFrame(frame.current);
  }, []);
  return live;
}
