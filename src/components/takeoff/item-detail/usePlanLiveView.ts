"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import type { PlanPlacement } from "./planMotion";

/** The wheel at rest this long ends its zoom: the view is drawn then, once. */
export const WHEEL_REST_MS = 140;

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
};

export type PlanLiveView<V> = {
  /** The view a gesture under way has reached, not drawn yet; null between gestures. */
  waiting: () => V | null;
  /** Where the page is seen now: the gesture's view, or the one drawn. */
  placement: () => PlanPlacement;
  /** A step of a gesture: laid on the sheet at once after a quiet frame, else at the next animation frame. */
  step: (view: V) => void;
  /** The gesture ends: its view is drawn, once. */
  settle: () => void;
  /** The gesture ends unless another step comes within `ms` (the wheel). */
  settleAfter: (ms: number) => void;
  /** Another change of the view, started from the gesture's, replaces it: nothing waits any more. */
  drop: () => void;
};

const translate = ({ x, y }: PlanPlacement) => `translate(${x}px, ${y}px)`;

/**
 * The view of a plan while the member moves it (a drag, a pinch, the wheel), kept outside React: each step is laid on the
 * sheet's transform, at most once per animation frame (its pan, and its zoom as a scale of the page drawn at the view
 * drawn last, about the page's corner); the screen is drawn again once, when the gesture ends (the pointer lifts or loses
 * its capture, the wheel rests). A plan of thousands of marks followed the finger at the pace React redrew them all.
 *
 * The host owns the sheet's transform through this hook: after each render, the sheet is laid where the screen drew it,
 * or where the gesture still under way has it.
 */
export function usePlanLiveView<V>(scope: RefObject<PlanLiveScope<V> | null>): PlanLiveView<V> {
  const waiting = useRef<V | null>(null);
  const frame = useRef<number | null>(null);
  /** A step came while a frame was awaited: it is laid at that frame. */
  const dirty = useRef(false);
  const rest = useRef<ReturnType<typeof setTimeout> | null>(null);
  const moving = useRef(false);

  const live = useMemo<PlanLiveView<V>>(() => {
    const lay = () => {
      const view = waiting.current;
      const current = scope.current;
      if (view === null || !current?.sheet || !(current.placed.scale > 0)) return;
      const at = current.placementOf(view);
      current.sheet.style.transform = `${translate(at)} scale(${at.scale / current.placed.scale})`;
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
    const settle = () => {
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
      step: (view) => {
        waiting.current = view;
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
      settleAfter: (ms) => {
        if (rest.current !== null) clearTimeout(rest.current);
        rest.current = setTimeout(settle, ms);
      },
      drop: () => {
        end();
        waiting.current = null;
      },
    };
  }, [scope]);

  // After each render: the sheet where the screen drew it, or where the gesture under way has it.
  useLayoutEffect(() => {
    const current = scope.current;
    if (!current?.sheet) return;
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
