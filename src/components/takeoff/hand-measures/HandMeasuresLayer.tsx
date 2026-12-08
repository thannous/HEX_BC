"use client";

import { useEffect, useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent } from "react";

import { PlanTracesLayer, type PlanTraceDraft } from "@/components/plan-traces/PlanTracesLayer";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { nudgeCountPoint, visibleCountRegion } from "@/lib/takeoff/count-marks-view";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { isSecondTap, type HandMeasurePointer } from "@/lib/takeoff/plan-traces/hand-measures";
import { cn } from "@/lib/utils";

import { HAND_MEASURES_PLAN_KEYS_HELP, useHandMeasures } from "./handMeasuresContext";

/**
 * The poste's tracés over its plan's page, and the surface a hand tool takes the pointer on. Without a tool on, it takes
 * no pointer at all: a click reaches the counted marks under it, a drag pans the plan. With one, a click (a press and a
 * release within a few pixels; the frame keeps a drag for its pan, a pinch for its zoom) lays a vertex, takes a run or
 * points a dimension's end; a second tap at the same place ends the stroke. A pen or a finger tap is a click. With the
 * focus on it, the arrows move a pointer, Space acts at it, Enter ends, Backspace takes the last vertex back, Escape
 * cancels the stroke, then leaves the tool.
 */

/** A press that moved more than this, in pixels, was a pan, not a click. */
const CLICK_SLOP = 4;

const coarse = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

function pointerKind(type: string | undefined): HandMeasurePointer {
  if (type === "pen") return "pen";
  if (type === "touch") return "touch";
  if (type === "mouse") return "mouse";
  return coarse() ? "touch" : "mouse";
}

export function HandMeasuresLayer({ frame }: { frame: ItemDetailPageFrame }) {
  const hand = useHandMeasures();
  const helpId = useId();
  const surface = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number; kind: HandMeasurePointer } | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const hoverFrame = useRef<number | null>(null);
  const setFrame = hand?.setFrame;

  // The scope knows the page drawn: its size and geometry, the screen's scale, the part shown, the strokes' reader.
  const region = visibleCountRegion({ frame: frame.frame, offset: frame.offset, scale: frame.scale, size: frame.size });
  const [rx0, ry0, rx1, ry1] = region ? [region.x0, region.y0, region.x1, region.y1] : [0, 0, 0, 0];
  const hasRegion = region !== null;
  useEffect(() => {
    setFrame?.({ page: frame.page, size: frame.size, geometry: frame.geometry, scale: frame.scale, centre: frame.centre,
      visible: hasRegion ? { x0: rx0, y0: ry0, x1: rx1, y1: ry1 } : null, drawnStrokes: frame.drawnStrokes });
  }, [frame.centre, frame.drawnStrokes, frame.geometry, frame.page, frame.scale, frame.size, hasRegion, rx0, rx1, ry0, ry1, setFrame]);
  useEffect(() => () => setFrame?.(null), [setFrame]);

  // A tool takes the keyboard on the plan, wherever it was turned on from (the toolbar, a key).
  const tool = hand?.tool ?? null;
  useEffect(() => {
    if (tool) surface.current?.focus({ preventScroll: true });
    // A hover frame requested while the tool was on is dropped with it.
    else if (hoverFrame.current !== null) {
      cancelAnimationFrame(hoverFrame.current);
      hoverFrame.current = null;
    }
  }, [tool]);
  useEffect(() => () => {
    if (hoverFrame.current !== null) cancelAnimationFrame(hoverFrame.current);
  }, []);

  if (!hand || hand.status !== "ready") return null;
  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;

  const pointAt = (event: ReactMouseEvent | ReactPointerEvent): PlanTracePoint | null => {
    const box = surface.current?.getBoundingClientRect();
    if (!box || !(box.width > 0) || !(box.height > 0)) return null;
    const x = (event.clientX - box.left) / box.width;
    const y = (event.clientY - box.top) / box.height;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
  };

  const onPointerDown = (event: ReactPointerEvent) => {
    press.current = { x: event.clientX, y: event.clientY, kind: pointerKind(event.pointerType) };
  };
  // A mouse previews: the stroke's next segment follows it, the run under it shows before the click.
  const onPointerMove = (event: ReactPointerEvent) => {
    if (event.pointerType !== "mouse" || event.buttons !== 0) return;
    const point = pointAt(event);
    if (hoverFrame.current !== null) cancelAnimationFrame(hoverFrame.current);
    hoverFrame.current = requestAnimationFrame(() => {
      hoverFrame.current = null;
      hand.hover(point);
    });
  };
  const onClick = (event: ReactMouseEvent) => {
    const start = press.current;
    press.current = null;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP) return;
    const point = pointAt(event);
    if (!point) return;
    const tap = { at: event.timeStamp, x: event.clientX, y: event.clientY };
    // The second tap of a double tap (or click) ends the stroke; it lays nothing, nor takes a run twice.
    if (isSecondTap(lastTap.current, tap)) {
      lastTap.current = null;
      if (hand.tool === "trace") hand.finish();
      return;
    }
    lastTap.current = tap;
    hand.act(point, start?.kind ?? pointerKind((event.nativeEvent as PointerEvent).pointerType));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    switch (event.key) {
      case "Escape": handled(); hand.escape(); return;
      case "Enter": handled(); if (hand.tool === "trace") hand.finish(); else hand.act(null, "pen"); return;
      case " ": handled(); hand.act(null, "pen"); return;
      case "Backspace": case "Delete": handled(); hand.undoVertex(); return;
    }
    const from = hand.pointer ?? (region ? { x: (region.x0 + region.x1) / 2, y: (region.y0 + region.y1) / 2 } : null);
    const next = from ? nudgeCountPoint(from, event, frame.size) : null;
    if (!next) return;
    handled();
    hand.movePointer(next);
    hand.hover(next);
    frame.centre(next);
  };

  const { scaleDraft } = hand;
  const dimension = scaleDraft.from ? [scaleDraft.from, ...(scaleDraft.to ? [scaleDraft.to] : [])] : [];
  const draft: PlanTraceDraft | null = tool === "follow" ? (hand.preview ? { kind: "length", ...hand.preview } : null)
    : dimension.length ? { kind: "length", points: dimension, value: null }
      : hand.draft.length ? { kind: "length", points: hand.draft, value: hand.draftValue } : null;
  const label = tool === "trace" ? `Tracé d’une longueur, page ${frame.page} : ${hand.laid} points posés`
    : tool === "follow" ? `Suivre un trait du plan, page ${frame.page}` : `Pose de l’échelle, page ${frame.page}`;

  return (
    <div className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="mesures-main-calque"
      data-tool={tool ?? "aucun"}>
      <PlanTracesLayer sheet={{ width, height }} page={frame.size} traces={hand.traces} draft={draft}
        selected={hand.selectedId ? [hand.selectedId] : []} label="Tracés du poste sur le plan" />
      {tool ? (
        <div ref={surface} role="group" tabIndex={0} aria-label={label} aria-describedby={helpId} data-testid="mesures-main-surface"
          className={cn("pointer-events-auto absolute inset-0 cursor-crosshair focus-visible:outline-2 focus-visible:outline-offset-2",
            "focus-visible:outline-ring")}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerLeave={() => hand.hover(null)} onClick={onClick}
          onKeyDown={onKeyDown}>
          <p id={helpId} className="sr-only">{HAND_MEASURES_PLAN_KEYS_HELP}</p>
          {hand.pointer ? (
            <span data-testid="mesures-main-reticule" aria-hidden="true"
              className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary"
              style={{ left: `${hand.pointer.x * 100}%`, top: `${hand.pointer.y * 100}%` }}>
              <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-primary" />
              <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-primary" />
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
