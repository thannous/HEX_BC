"use client";

import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";

import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import { PlanTracesLayer, type PlanTraceDraft } from "@/components/plan-traces/PlanTracesLayer";
import { usePlanPointers } from "@/components/plan-traces/usePlanPointers";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { Button } from "@/components/ui/button";
import { nudgeCountPoint, visibleCountRegion } from "@/lib/takeoff/count-marks-view";
import { PLAN_POINTER_SLOP, type PlanPointerIntent } from "@/lib/takeoff/plan-pointer-arbitration";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnSnapKind } from "@/lib/takeoff/plan-traces/drawn-snap";
import { halfwayAlong } from "@/lib/takeoff/plan-traces/geometry";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { cn } from "@/lib/utils";

import { HAND_MEASURES_PLAN_KEYS_HELP, useHandMeasures } from "./handMeasuresContext";
import { useTraceOrigins } from "./HandMeasuresRemoveDialog";

/**
 * The poste's tracés over its plan's page, and the surface a hand tool takes the pointer on, through the shared
 * arbitration of pointers (usePlanPointers, tool « point »): a pen presses, slides to aim and lays the point where it
 * lifts, its hover previewing; a mouse clicks to lay, moves to preview, drags to pan; a finger taps to lay until a pen
 * has been seen, then only navigates; a palm beside the pen does nothing (the plan's frame ignores it). The frame keeps
 * the pan and the pinch. Without a tool on, the layer takes no pointer but on the poste's tracés: a tap on one selects
 * it, « Retirer » at hand. With the focus on the surface, the arrows move a pointer, Space acts at it, Enter ends or
 * takes, Tab steps to the next run, Ctrl/⌘ + Z or Backspace takes the last point back, Escape cancels, then leaves.
 */

const coarse = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

/** How what the tip is caught on is said, beside its marker (its shape alone is never the only sign), in the interface's language. */
export function useCaughtWords() {
  const { text: uiText } = useUiLanguage();
  return (kind: DrawnSnapKind) => (kind === "end" ? uiText("Accroché à une extrémité") : kind === "junction" ? uiText("Accroché à un embranchement")
    : kind === "turn" ? uiText("Accroché à un angle") : uiText("Accroché au trait"));
}

function CaughtMarker({ kind, x, y }: { kind: DrawnSnapKind; x: number; y: number }) {
  const common = { fill: "var(--trace-halo)", stroke: "var(--trace-selection)", strokeWidth: 2 };
  // Told apart by shape, not by colour: a square on an end, a ring on a junction, a diamond on a turn, a dot on the stroke.
  if (kind === "end") return <rect x={x - 6} y={y - 6} width={12} height={12} {...common} />;
  if (kind === "junction") return <g><circle cx={x} cy={y} r={8} {...common} /><circle cx={x} cy={y} r={2.5} fill="var(--trace-selection)" /></g>;
  if (kind === "turn") return <path d={`M ${x} ${y - 8} L ${x + 8} ${y} L ${x} ${y + 8} L ${x - 8} ${y} Z`} {...common} />;
  return <circle cx={x} cy={y} r={5} {...common} />;
}

const polylineOf = (points: readonly PlanTracePoint[], width: number, height: number) =>
  points.map((point) => `${point.x * width},${point.y * height}`).join(" ");

export function HandMeasuresLayer({ frame }: { frame: ItemDetailPageFrame }) {
  const hand = useHandMeasures();
  const { text: uiText } = useUiLanguage();
  const origins = useTraceOrigins();
  const helpId = useId();
  // The element actually rendered: the pointers are bound to it, and again to a new one (a layer drawn anew after a failed
  // read), never left on a node that is gone.
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const root = useMemo(() => ({ current: rootElement }), [rootElement]);
  const surface = useRef<HTMLDivElement>(null);
  const hoverFrame = useRef<number | null>(null);
  const touchSince = useRef(-Infinity);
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

  const tool = hand?.tool ?? null;
  // The plan stays where it is when a tool turns on or a card appears: a folding panel no longer re-fits it under the hand.
  const cardShown = tool !== null || Boolean(hand?.notice);
  const hold = frame.hold;
  useEffect(() => {
    if (cardShown) hold?.();
  }, [cardShown, hold]);
  // A tool takes the keyboard on the plan, wherever it was turned on from (the toolbar, a key).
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

  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  const toPoint = (at: { x: number; y: number }): PlanTracePoint | null => {
    if (!(width > 0) || !(height > 0)) return null;
    const point = { x: at.x / width, y: at.y / height };
    return point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1 ? point : null;
  };
  const onIntent = (intent: PlanPointerIntent) => {
    if (!hand?.tool) return;
    switch (intent.type) {
      case "tap": {
        // A finger that ended a pinch lays nothing.
        if (intent.pointer === "touch" && frame.pinchedSince?.(touchSince.current)) return;
        const point = toPoint(intent.at);
        if (point) hand.act(point, intent.pointer);
        return;
      }
      case "hover": case "stroke-start": hand.hover(toPoint(intent.at)); return;
      case "stroke-move": {
        const last = intent.samples.at(-1);
        if (last) hand.hover(toPoint(last));
        return;
      }
      case "stroke-end": {
        // A pen lays its point where it lifts.
        const point = toPoint(intent.at);
        if (point) hand.act(point, "pen");
        return;
      }
      case "stroke-cancel": hand.hover(null); return;
      default: return;
    }
  };
  const { penSeen } = usePlanPointers(root, { tool: "point", onIntent, disabled: !tool });
  /** Where a finger pressed, to tell a tap from a pan; and whether the finger's rule was said already. */
  const fingerDown = useRef<{ id: number; x: number; y: number } | null>(null);
  const fingerSaid = useRef(false);

  if (!hand || hand.status !== "ready") return null;

  // A pen aims on the plan: the frame does not pan under it. A finger's press is remembered (a pinch after it lays nothing).
  const onPointerDown = (event: ReactPointerEvent) => {
    if (event.pointerType === "pen") event.stopPropagation();
    if (event.pointerType === "touch") {
      touchSince.current = event.timeStamp;
      fingerDown.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    }
  };
  // Once a pen is in use a finger only moves the plan: the first finger tap that lays nothing says so, once.
  const onPointerUp = (event: ReactPointerEvent) => {
    const down = fingerDown.current;
    if (event.pointerType !== "touch" || !down || down.id !== event.pointerId) return;
    fingerDown.current = null;
    if (!penSeen || fingerSaid.current || frame.pinchedSince?.(touchSince.current)
      || Math.hypot(event.clientX - down.x, event.clientY - down.y) >= PLAN_POINTER_SLOP.touch) return;
    fingerSaid.current = true;
    hand.inform(uiText("Le stylet est en service : le doigt déplace le plan, le stylet pose les points."));
  };
  // A mouse previews: the stroke's next segment follows it, the run under it shows before the click.
  const onPointerMove = (event: ReactPointerEvent) => {
    if (event.pointerType !== "mouse" || event.buttons !== 0) return;
    const box = surface.current?.getBoundingClientRect();
    const point = box && box.width > 0 ? toPoint({ x: (event.clientX - box.left) * (width / box.width),
      y: (event.clientY - box.top) * (height / box.height) }) : null;
    if (hoverFrame.current !== null) cancelAnimationFrame(hoverFrame.current);
    hoverFrame.current = requestAnimationFrame(() => {
      hoverFrame.current = null;
      hand.hover(point);
    });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.altKey) return;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "z") {
      if (!hand.laid) return;
      handled();
      hand.undoVertex();
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    switch (event.key) {
      case "Escape": handled(); hand.escape(); return;
      case "Enter":
        handled();
        if (hand.tool === "trace") hand.finish();
        else if (hand.tool === "follow" && hand.follow.shown) hand.follow.take();
        else hand.act(null, "pen");
        return;
      case " ": handled(); hand.act(null, "pen"); return;
      case "Backspace": case "Delete": handled(); hand.undoVertex(); return;
      case "Tab":
        // The next run under the first tap; otherwise Tab leaves the plan as anywhere.
        if (hand.tool === "follow" && (hand.follow.shown?.candidates ?? 0) > 1 && !event.shiftKey) {
          handled();
          hand.follow.nextCandidate();
        }
        return;
    }
    const from = hand.pointer ?? (region ? { x: (region.x0 + region.x1) / 2, y: (region.y0 + region.y1) / 2 } : null);
    const next = from ? nudgeCountPoint(from, event, frame.size) : null;
    if (!next) return;
    handled();
    hand.movePointer(next);
    hand.hover(next);
    frame.centre(next);
  };

  const { scaleDraft, follow } = hand;
  const dimension = scaleDraft.from ? [scaleDraft.from, ...(scaleDraft.to ? [scaleDraft.to] : [])] : [];
  const draft: PlanTraceDraft | null = tool === "follow" ? (hand.preview ? { kind: "length", ...hand.preview } : null)
    : dimension.length ? { kind: "length", points: dimension, value: null }
      : hand.draft.length ? { kind: "length", points: hand.draft, value: hand.draftValue } : null;
  const label = uiFill(tool === "trace" ? (hand.laid > 1 ? uiText("Tracé d’une longueur, page {page} : {count} points posés")
    : uiText("Tracé d’une longueur, page {page} : {count} point posé"))
    : tool === "follow" ? uiText("Suivre un trait du plan, page {page}") : uiText("Pose de l’échelle, page {page}"), { page: frame.page, count: hand.laid });
  const selected = !tool && hand.selectedId ? hand.traces.find((trace) => trace.id === hand.selectedId) ?? null : null;
  const selectedAt = selected && selected.shape.kind === "length" ? halfwayAlong(selected.shape.points, frame.size).point : null;
  const hitWidth = coarse() ? 28 : 14;
  const caught = hand.caught;

  return (
    <div ref={setRootElement} className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="mesures-main-calque"
      data-tool={tool ?? "aucun"}>
      <PlanTracesLayer sheet={{ width, height }} page={frame.size} traces={hand.traces} draft={draft}
        selected={hand.selectedId ? [hand.selectedId] : []} label="Tracés du poste sur le plan" />
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} aria-hidden="true">
        {/* What « Suivre un trait » has selected, not taken yet: the tracé's blue at about a tracé's weight, dashed so that it
            reads as not taken, and without a halo, so the printed line shows between the dashes. */}
        {(follow.shown?.polylines ?? []).map((points, index) => (
          <polyline key={index} data-testid="mesures-main-selection" points={polylineOf(points, width, height)} fill="none"
            stroke="var(--trace-measure)" strokeWidth={2.5} strokeDasharray="7 6" strokeLinecap="butt" strokeLinejoin="round"
            strokeOpacity={0.9} />
        ))}
        {/* The poste's tracés take a tap where no tool is on: a wide invisible line, a finger's width on a touch screen. */}
        {!tool ? hand.traces.map((trace) => (trace.shape.kind === "length" ? (
          <polyline key={trace.id} data-testid="mesures-main-cible" data-trace={trace.id} className="cursor-pointer"
            points={polylineOf(trace.shape.points, width, height)} fill="none" stroke="transparent" strokeWidth={hitWidth}
            strokeLinecap="round" pointerEvents="stroke"
            onClick={(event) => { event.stopPropagation(); hand.select(trace.id === hand.selectedId ? null : trace.id); }} />
        ) : null)) : null}
        {caught ? (
          <g data-testid="mesures-main-accroche" data-kind={caught.kind}>
            <CaughtMarker kind={caught.kind} x={caught.point.x * width} y={caught.point.y * height} />
          </g>
        ) : null}
      </svg>
      {selected && selectedAt ? (
        <div role="group" aria-label={uiFill(uiText("Tracé {number} sélectionné"), { number: hand.traces.indexOf(selected) + 1 })}
          data-testid="mesures-main-trace-choisi"
          className="pointer-events-auto absolute flex -translate-x-1/2 translate-y-3 items-center gap-1 rounded-control border border-border bg-surface p-1 text-xs shadow-md"
          style={{ left: selectedAt.x * width, top: selectedAt.y * height }}>
          <span className="whitespace-nowrap px-1 font-mono">
            {selected.value && !("refused" in selected.value) ? formatPlanTraceValue(selected.value) : uiText("Sans échelle")} · {origins[selected.origin]}
          </span>
          {hand.canEdit ? <Button size="xs" variant="outline" className="pointer-coarse:h-11" onClick={() => hand.askRemove(selected.id)}>Retirer</Button> : null}
          <Button size="xs" variant="ghost" className="pointer-coarse:h-11" onClick={() => hand.select(null)}>Fermer</Button>
        </div>
      ) : null}
      {tool ? (
        <div ref={surface} role="group" tabIndex={0} aria-label={label} aria-describedby={helpId} data-testid="mesures-main-surface"
          className={cn("pointer-events-auto absolute inset-0 cursor-crosshair focus-visible:outline-2 focus-visible:outline-offset-2",
            "focus-visible:outline-ring")}
          onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerMove={onPointerMove} onPointerLeave={() => hand.hover(null)} onKeyDown={onKeyDown}>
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
