"use client";

import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent } from "react";

import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import { PlanTracesLayer, type PlanTraceDraft } from "@/components/plan-traces/PlanTracesLayer";
import { usePlanPointers } from "@/components/plan-traces/usePlanPointers";
import { onPlanPage, planSheetPoint, type ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { svgPointsOf } from "@/components/takeoff/plan-overlay-geometry";
import { usePlanShapes } from "@/components/takeoff/plan-shapes/planShapesContext";
import { usePlanTargetPress } from "@/components/takeoff/usePlanTargetPress";
import { Button } from "@/components/ui/button";
import { nudgeCountPoint, visibleCountRegion } from "@/lib/takeoff/count-marks-view";
import { isCoarsePointer, PLAN_HIT_WIDTH, PLAN_POINTER_SLOP, type PlanPointerIntent } from "@/lib/takeoff/plan-pointer-arbitration";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnSnapKind } from "@/lib/takeoff/plan-traces/drawn-snap";
import { areaInSquarePoints, halfwayAlong, surfaceCentre } from "@/lib/takeoff/plan-traces/geometry";
import { handTraceGesture } from "@/lib/takeoff/plan-traces/hand-stroke-style";
import { HAND_MEASURE_SENTENCES as SAY, HAND_MEASURE_WORDS } from "@/lib/takeoff/plan-traces/hand-measures";
import { planTraceChipScaleNote } from "@/lib/takeoff/plan-traces/scale";
import { formatPlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { cn } from "@/lib/utils";

import { offloadPreview } from "./followReader";
import { useHandMeasuresScope, useHandTip, type HandMeasuresContextValue } from "./handMeasuresContext";
import { useTraceOrigins } from "./HandMeasuresRemoveDialog";
import { useHandStrokes } from "./HandStrokeMenu";

/**
 * The poste's tracés over its plan's page, and the surface a hand tool takes the pointer on, through the shared
 * arbitration of pointers (usePlanPointers, tool « point »): a pen presses, slides to aim and lays the point where it
 * lifts, its hover previewing; a mouse clicks to lay, moves to preview, drags to pan; a finger taps to lay until a pen
 * has been seen, then only navigates; a palm beside the pen does nothing (the plan's frame ignores it). The frame keeps
 * the pan and the pinch. Without a tool on, the layer takes no pointer but on the poste's tracés: a tap on a line, on a
 * surface's edge (a line's tolerance) or on the label of its value selects it, « Retirer » at hand; a press that slid
 * (the plan moved under it) selects nothing. The inside of a surface takes nothing: it may cover a whole room, and what
 * is in it (a mark, a printed symbol, the plan to drag) answers as if no surface were traced. With the focus on the
 * surface, the arrows move a pointer, Space acts at it, Enter ends, takes or saves the zone found, Tab steps to the next
 * run, Ctrl/⌘ + Z or Backspace takes the last point back, Escape cancels, then leaves. A zone « Remplir une zone » found
 * is drawn filled and dashed, as not saved, until « Enregistrer la zone ». Each tracé, the stroke being laid and what a
 * gesture shows before it is taken are drawn in the look the member chose for that gesture (useHandStrokes).
 */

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

export function HandMeasuresLayer({ frame }: { frame: ItemDetailPageFrame }) {
  // Whatever the poste's unit: « Tracer puis choisir » draws here too (its tracés are empty where the unit is not served).
  const hand = useHandMeasuresScope();
  const shapes = usePlanShapes();
  const erasing = Boolean(shapes?.erasing);
  const tip = useHandTip();
  const { text: uiText } = useUiLanguage();
  const origins = useTraceOrigins();
  const strokes = useHandStrokes();
  const handTraces = hand?.traces;
  const selectedId = hand?.selectedId;
  const selectedIds = useMemo(() => selectedId ? [selectedId] : [], [selectedId]);
  const traces = useMemo(() => (handTraces ?? []).map((trace) => ({ ...trace, stroke: strokes[handTraceGesture(trace)] })),
    [handTraces, strokes]);
  const helpId = useId();
  // The element actually rendered: the pointers are bound to it, and again to a new one (a layer drawn anew after a failed
  // read), never left on a node that is gone.
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const root = useMemo(() => ({ current: rootElement }), [rootElement]);
  const surface = useRef<HTMLDivElement>(null);
  const hoverFrame = useRef<number | null>(null);
  const touchSince = useRef(-Infinity);
  const setFrame = hand?.setFrame;

  // The scope knows the page drawn: its size and geometry, the strokes' reader. A pan or a zoom changes none of it: the
  // screen's scale, the part shown and how to centre a point are read from the view as it is drawn when they are needed (a
  // step of a gesture is never copied into the scope).
  const given = useRef(frame);
  useLayoutEffect(() => { given.current = frame; });
  const now = useCallback(() => given.current.latest?.() ?? given.current, []);
  const scaleNow = useCallback(() => now().scale, [now]);
  const centre = useCallback((point: PlanTracePoint) => now().centre(point), [now]);
  const visible = useCallback(() => {
    const shown = now();
    return visibleCountRegion({ frame: shown.frame, offset: shown.offset, scale: shown.scale, size: shown.size });
  }, [now]);
  useEffect(() => {
    setFrame?.({ page: frame.page, size: frame.size, geometry: frame.geometry, scale: scaleNow, centre, visible, drawnStrokes: frame.drawnStrokes,
      printedLabels: frame.printedLabels });
  }, [centre, frame.drawnStrokes, frame.geometry, frame.page, frame.printedLabels, frame.size, scaleNow, setFrame, visible]);
  useEffect(() => () => setFrame?.(null), [setFrame]);

  const tool = hand?.tool ?? null;
  // The plan stays where it is when a tool turns on or a card appears: a folding panel no longer re-fits it under the hand.
  const cardShown = tool !== null || Boolean(hand?.notice);
  const hold = frame.hold;
  useEffect(() => {
    if (cardShown) hold?.();
  }, [cardShown, hold]);
  const cancelHoverFrame = useCallback(() => {
    if (hoverFrame.current !== null) {
      cancelAnimationFrame(hoverFrame.current);
      hoverFrame.current = null;
    }
  }, []);
  // A tool takes the keyboard on the plan. A pending preview belongs to this page and tool alone.
  useEffect(() => {
    if (tool) surface.current?.focus({ preventScroll: true });
    return cancelHoverFrame;
  }, [cancelHoverFrame, tool, tip.hover]);

  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  // A pointer is on the sheet as the screen lays it, which a zoom under way scales before it is drawn again.
  const toPoint = (at: { x: number; y: number }): PlanTracePoint | null => planSheetPoint(rootElement, at);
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
      // Only a pen hovers above the plan or strokes on it with a point tool (a mouse previews by its own moves, below).
      case "hover": case "stroke-start": tip.hover(toPoint(intent.at), "pen"); return;
      case "stroke-move": {
        const last = intent.samples.at(-1);
        if (last) tip.hover(toPoint(last), "pen");
        return;
      }
      case "stroke-end": {
        // A pen lays its point where it lifts.
        const point = toPoint(intent.at);
        if (point) hand.act(point, "pen");
        return;
      }
      case "stroke-cancel": tip.hover(null); return;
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
    // On the sheet as it is laid out now, whatever moves it (a gesture, a move to a place brought into view).
    const box = surface.current?.getBoundingClientRect();
    const point = box && box.width > 0 && box.height > 0
      ? onPlanPage({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }) : null;
    cancelHoverFrame();
    // The worker coalesces moves itself. Give it this frame to calculate the next preview.
    if (tool === "follow" && hand.strokes.status === "read" && offloadPreview(hand.strokes.index)) {
      tip.hover(point, "mouse");
      return;
    }
    hoverFrame.current = requestAnimationFrame(() => {
      hoverFrame.current = null;
      tip.hover(point, "mouse");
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
        // A key held repeats: once is what was asked (a zone found by a first Enter is never saved by its repeat).
        if (event.repeat) return;
        if (hand.tool === "trace" || hand.tool === "pick") {
          if (!hand.pick.picked) hand.finish();
        }
        else if (hand.tool === "follow" && hand.follow.shown) hand.follow.take();
        // Enter saves the zone shown, and only it: Space finds one, so a zone is seen before it is saved.
        else if (hand.tool === "fill") {
          if (hand.fill.shown) hand.fill.confirm();
        } else hand.act(null, "pen");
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
    const region = visible();
    const from = hand.pointer ?? (region ? { x: (region.x0 + region.x1) / 2, y: (region.y0 + region.y1) / 2 } : null);
    const next = from ? nudgeCountPoint(from, event, frame.size) : null;
    if (!next) return;
    handled();
    hand.movePointer(next);
    // The keyboard's pointer acts as a pen (Space, Enter): its preview reads with a pen's reach.
    tip.hover(next, "pen");
    frame.centre(next);
  };

  const { scaleDraft, follow } = hand;
  const dimension = scaleDraft.from ? [scaleDraft.from, ...(scaleDraft.to ? [scaleDraft.to] : [])] : [];
  const words = HAND_MEASURE_WORDS[hand.measure];
  const drawn = tool === "pick" ? hand.pick.measure : hand.measure;
  // The scale's dimension is no tracé: it keeps the measure's blue.
  const draft: PlanTraceDraft | null = tool === "fill" ? null
    : tool === "follow" ? (tip.preview ? { kind: "length", ...tip.preview, stroke: strokes.follow } : null)
    : dimension.length ? { kind: "length", points: dimension, value: null }
      : tip.draft.length ? { kind: drawn, points: tip.draft, value: tip.draftValue, stroke: strokes.trace } : null;
  const label = uiFill(tool === "pick" ? uiText("Tracer puis choisir, page {page}")
    : tool === "trace" ? uiText(hand.laid > 1 ? words.tracing.many : words.tracing.one)
    : tool === "follow" ? uiText("Suivre un trait du plan, page {page}") : tool === "fill" ? uiText("Remplir une zone, page {page}")
      : uiText("Pose de l’échelle, page {page}"), { page: frame.page, count: hand.laid });
  const zone = tool === "fill" ? hand.fill.shown : null;
  const selected = !tool && hand.selectedId ? hand.traces.find((trace) => trace.id === hand.selectedId) ?? null : null;
  // Where the tracé's value sits: halfway along a length, at a surface's centre of area.
  const selectedAt = !selected ? null : selected.shape.kind === "surface" ? surfaceCentre(selected.shape.points)
    : selected.shape.kind === "length" ? halfwayAlong(selected.shape.points, frame.size).point : null;
  const hitWidth = isCoarsePointer() ? PLAN_HIT_WIDTH.coarse : PLAN_HIT_WIDTH.fine;
  const caught = tip.caught;
  return (
    <div ref={setRootElement} className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="mesures-main-calque"
      data-tool={erasing ? "gomme" : tool ?? "aucun"}>
      <PlanTracesLayer sheet={{ width, height }} page={frame.size} traces={traces} draft={draft}
        selected={selectedIds} label="Tracés du poste sur le plan" />
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} aria-hidden="true">
        {/* What « Suivre un trait » has selected, not taken yet: the gesture's colour at about its weight, dashed so that it
            reads as not taken, and without a halo, so the printed line shows between the dashes. */}
        {(follow.shown?.polylines ?? []).map((points, index) => (
          <polyline key={index} data-testid="mesures-main-selection" points={svgPointsOf(points, width, height)} fill="none"
            stroke={strokes.follow.colour} strokeWidth={Math.max(1.5, strokes.follow.width - 0.5)} strokeDasharray="7 6" strokeLinecap="butt"
            strokeLinejoin="round" strokeOpacity={0.9} />
        ))}
        {follow.shown?.exceptions.map(({ points, included }, i) => included ? null : (
          <polyline key={`hors-mesure-${i}`} data-testid="mesures-main-exclu" points={svgPointsOf(points, width, height)}
            fill="none" stroke="var(--warning)" strokeWidth={4} strokeDasharray="3 4" />
        ))}
        {(follow.shown?.inferred ?? []).map((points, index) => (
          <polyline key={`raccord-${index}`} data-testid="mesures-main-raccord" points={svgPointsOf(points, width, height)} fill="none"
            stroke="var(--warning)" strokeWidth={Math.max(2, strokes.follow.width)} strokeLinecap="round" strokeLinejoin="round" />
        ))}
        {/* The zone « Remplir une zone » found, not saved yet: the gesture's colour as a tint and a dashed outline, as a
            selection not taken, so that a zone leaking through an open door into the next room shows before it is kept. */}
        {zone ? (
          <polygon data-testid="mesures-main-zone" points={svgPointsOf(zone.points, width, height)} fill={strokes.fill.tint}
            stroke={strokes.fill.colour} strokeWidth={Math.max(1.5, strokes.fill.width - 0.5)} strokeDasharray="7 6" strokeLinejoin="round"
            strokeOpacity={0.9} />
        ) : null}
        {/* What is about to be kept over a tracé already kept (useHandOverlap): the tracés overlapped, another poste's
            included, outlined in the warning's colour, and the common part drawn over them, thick, so the member sees
            where before choosing. */}
        {hand.overlap ? (
          <g data-testid="mesures-main-chevauchement">
            {hand.overlap.others.map((other, index) => (other.kind === "surface" ? (
              <polygon key={`o${index}`} points={svgPointsOf(other.points, width, height)} fill="none" stroke="var(--warning)"
                strokeWidth={1.5} strokeDasharray="4 3" strokeLinejoin="round" />
            ) : (
              <polyline key={`o${index}`} points={svgPointsOf(other.points, width, height)} fill="none" stroke="var(--warning)"
                strokeWidth={1.5} strokeDasharray="4 3" strokeLinecap="round" strokeLinejoin="round" />
            )))}
            {hand.overlap.pieces.map((piece, index) => (piece.kind === "surface" ? (
              <polygon key={`p${index}`} data-testid="mesures-main-chevauchement-part" points={svgPointsOf(piece.points, width, height)}
                fill="color-mix(in oklab, var(--warning) 35%, transparent)" stroke="var(--warning)" strokeWidth={2} strokeLinejoin="round" />
            ) : (
              <polyline key={`p${index}`} data-testid="mesures-main-chevauchement-part" points={svgPointsOf(piece.points, width, height)}
                fill="none" stroke="var(--warning)" strokeWidth={6} strokeOpacity={0.7} strokeLinecap="round" strokeLinejoin="round" />
            )))}
          </g>
        ) : null}
        {caught ? (
          <g data-testid="mesures-main-accroche" data-kind={caught.kind}>
            <CaughtMarker kind={caught.kind} x={caught.point.x * width} y={caught.point.y * height} />
          </g>
        ) : null}
      </svg>
      {!tool ? <TraceTargets traces={hand.traces} size={frame.size} hitWidth={hitWidth}
        selectedId={hand.selectedId} select={hand.select} erasing={erasing} pinchedSince={frame.pinchedSince}
        askRemove={hand.canEdit && !hand.settling && !shapes?.eraserUnavailable ? hand.askRemove : undefined} /> : null}
      {selected && selectedAt ? (
        <div role="group" aria-label={uiFill(uiText("Tracé {number} sélectionné"), { number: hand.traces.indexOf(selected) + 1 })}
          data-testid="mesures-main-trace-choisi"
          className="pointer-events-auto absolute flex -translate-x-1/2 translate-y-3 items-center gap-1 rounded-control border-2 border-primary bg-surface p-1 text-xs shadow-lg"
          style={{ left: selectedAt.x * width, top: selectedAt.y * height }}>
          <span className="whitespace-nowrap px-1 font-mono text-sm font-semibold text-foreground">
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
          onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerMove={onPointerMove}
          onPointerLeave={() => { cancelHoverFrame(); tip.hover(null); }} onKeyDown={onKeyDown}>
          <p id={helpId} className="sr-only">{uiText(tool === "fill" ? SAY.fillKeys : words.keys)}</p>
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

/** Hit areas share the page's viewBox. Panning and zooming change neither the points nor the screen tolerance. */
const TraceTargets = memo(function TraceTargets({ traces, size, hitWidth, selectedId, select, erasing, askRemove, pinchedSince }:
  Pick<HandMeasuresContextValue, "traces" | "selectedId" | "select"> & {
    size: ItemDetailPageFrame["size"]; hitWidth: number; erasing: boolean;
    askRemove?: (id: string) => void; pinchedSince?: ItemDetailPageFrame["pinchedSince"];
  }) {
  const { text: uiText } = useUiLanguage();
  const { press, over } = usePlanTargetPress(erasing, pinchedSince);

  // The targets of a tap, in the order drawn (PlanTracesLayer): surfaces under lines, a larger surface under a smaller
  // one, so a run drawn along a room's wall and a room traced inside another stay reachable.
  const area = (trace: (typeof traces)[number]) => (trace.shape.kind === "surface" ? areaInSquarePoints(trace.shape.points, size) : -1);
  const targets = traces.filter((trace) => trace.shape.kind === "length" || trace.shape.kind === "surface")
    .map((trace, order) => ({ trace, order, area: area(trace) })).sort((left, right) => right.area - left.area || left.order - right.order);
  const locked = erasing && !askRemove;
  const target = (trace: (typeof traces)[number]) => press(trace, () => {
    if (erasing) askRemove?.(trace.id);
    else select(trace.id === selectedId ? null : trace.id);
  }, !locked);
  /** Only the wide stroke takes a tap. Each trace also has one keyboard target, regardless of its label. */
  const edge = (trace: (typeof traces)[number], order: number) => ({
    "data-testid": "mesures-main-cible", "data-trace": trace.id, className: locked ? "cursor-not-allowed" : "cursor-pointer", fill: "none",
    stroke: over === trace.id ? "var(--color-danger)" : "transparent", strokeOpacity: 0.45, strokeWidth: hitWidth,
    vectorEffect: "non-scaling-stroke" as const, strokeLinejoin: "round" as const, pointerEvents: "stroke" as const, ...target(trace),
    ...(erasing && askRemove ? {
      role: "button", tabIndex: 0, "aria-label": uiFill(uiText("Retirer le tracé {number}"), { number: order + 1 }),
      onKeyDown: (event: ReactKeyboardEvent) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) askRemove(trace.id);
      },
    } : {}),
  });

  return (
    <>
      <svg className="absolute inset-0 overflow-visible" width="100%" height="100%" viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden={!erasing || locked}>
        {/* The poste's tracés take a tap where no tool is on: a wide invisible line along a length, along a surface's edge. */}
        {targets.map(({ trace, order }) => (trace.shape.kind === "surface" ? (
          <polygon key={trace.id} {...edge(trace, order)} points={svgPointsOf(trace.shape.points, size.width, size.height)} />
        ) : trace.shape.kind === "length" ? (
          <polyline key={trace.id} {...edge(trace, order)} points={svgPointsOf(trace.shape.points, size.width, size.height)} strokeLinecap="round" />
        ) : null))}
      </svg>
      {/* A surface is chosen by the label of its value too, at its centre of area: the same words in the same type as the
          chip drawn under it (PlanTracesLayer), unseen, so that the target is the label's size. */}
      {targets.map(({ trace }) => {
        const { shape, value } = trace;
        if (shape.kind !== "surface" || !value) return null;
        const centre = surfaceCentre(shape.points);
        const note = "refused" in value ? null : planTraceChipScaleNote(value.scale);
        return (
          <span key={trace.id} aria-hidden="true" data-testid="mesures-main-etiquette" data-trace={trace.id} {...target(trace)}
            className={cn("pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer select-none whitespace-nowrap border",
              "border-transparent px-1 text-transparent pointer-coarse:p-4", locked && "cursor-not-allowed", over === trace.id && "ring-2 ring-danger")}
            style={{ left: `${centre.x * 100}%`, top: `${centre.y * 100}%`, fontFamily: "var(--font-mono-family)", fontSize: "var(--font-size-2xs)",
              lineHeight: "var(--line-height-normal)", fontVariantNumeric: "tabular-nums" }}>
            {"refused" in value ? uiText("Sans échelle") : formatPlanTraceValue(value)}{note ? ` · ${note}` : ""}
          </span>
        );
      })}
    </>
  );
});
