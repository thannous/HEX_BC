"use client";

import { useEffect, useEffectEvent, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";

import { usePlanPointers } from "@/components/plan-traces/usePlanPointers";
import { useHandMeasures, useHandMeasuresScope } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { onPlanPage, planSheetPoint, type ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { Button } from "@/components/ui/button";
import type { PlanPointerIntent } from "@/lib/takeoff/plan-pointer-arbitration";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { polylinePiecesInside, rectangleOutline } from "@/lib/takeoff/shared-bands/geometry";
import { cn } from "@/lib/utils";

import { useSharedBands } from "./sharedBandsContext";

/**
 * The shared bands of the sheet shown, over the plan: each hatched, its label at its top-left corner (« Bande commune
 * avec Z1 : comptée sur Z1 »), chosen by a tap on its label for its commands; on a sheet that does not count a band, the
 * parts of the poste's lengths inside it drawn dashed over the tracé, which stays as it is. While a band is drawn, the
 * layer takes the taps (two opposite corners, or a polygon's vertices) through the plan's shared pointer arbitration.
 */

const points = (outline: readonly PlanTracePoint[], width: number, height: number) =>
  outline.map((point) => `${point.x * width},${point.y * height}`).join(" ");

export function SharedBandsLayer({ frame }: { frame: ItemDetailPageFrame }) {
  const bands = useSharedBands();
  // The poste's own measures (its tracés in the band), and the scope's tool whatever its unit (« Tracer puis choisir »).
  const hand = useHandMeasures();
  const scope = useHandMeasuresScope();
  const patternId = useId().replace(/:/g, "");
  const helpId = useId();
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const root = useMemo(() => ({ current: rootElement }), [rootElement]);
  const surface = useRef<HTMLDivElement>(null);
  const setSize = bands?.setSize;
  const { width: pageWidth, height: pageHeight } = frame.size;
  useEffect(() => {
    setSize?.({ width: pageWidth, height: pageHeight });
  }, [pageHeight, pageWidth, setSize]);
  const drawing = bands?.drawing ?? null;
  // A hand tool turned on ends the band being drawn (the bar turns the hand tool off before a band is drawn).
  const handTool = scope?.tool ?? null;
  const drawingOn = drawing !== null;
  const handToolOn = useEffectEvent(() => {
    if (bands?.drawing) bands.cancel();
  });
  useEffect(() => {
    if (handTool) handToolOn();
  }, [handTool]);
  useEffect(() => {
    if (drawingOn) surface.current?.focus({ preventScroll: true });
  }, [drawingOn]);

  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  // A pointer is on the sheet as the screen lays it, which a zoom under way scales before it is drawn again.
  const toPoint = (at: { x: number; y: number }): PlanTracePoint | null => planSheetPoint(rootElement, at);
  const onIntent = (intent: PlanPointerIntent) => {
    if (!bands?.drawing) return;
    if (intent.type === "tap" || intent.type === "stroke-end") {
      const point = toPoint(intent.at);
      if (point) bands.act(point);
    } else if (intent.type === "hover" || intent.type === "stroke-start") bands.hoverAt(toPoint(intent.at));
  };
  usePlanPointers(root, { tool: "point", onIntent, disabled: !drawingOn });

  // The parts of the poste's lengths this sheet leaves out, drawn over the tracés.
  const zones = bands?.zones;
  const traces = hand?.status === "ready" ? hand.traces : null;
  const excluded = useMemo(() => {
    if (!zones?.length || !traces) return [];
    const outlines = zones.map((zone) => zone.outline);
    return traces.flatMap((trace) => (trace.counted && trace.shape.kind === "length" ? polylinePiecesInside(trace.shape.points, outlines) : []));
  }, [traces, zones]);

  if (!bands) return null;

  const onPointerMove = (event: ReactPointerEvent) => {
    if (event.pointerType !== "mouse" || event.buttons !== 0) return;
    const box = surface.current?.getBoundingClientRect();
    // On the sheet as it is laid out now, whatever moves it.
    bands.hoverAt(box && box.width > 0 && box.height > 0
      ? onPlanPage({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }) : null);
  };
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (drawing?.points.length) bands.undoPoint();
      else bands.cancel();
    } else if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      bands.finish();
    } else if (event.key === "Backspace" || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z")) {
      event.preventDefault();
      event.stopPropagation();
      bands.undoPoint();
    }
  };

  const hover = bands.hover;
  const draft = !drawing ? null : drawing.mode === "rectangle"
    ? (drawing.points[0] && hover ? rectangleOutline(drawing.points[0], hover) : null)
    : [...drawing.points, ...(hover ? [hover] : [])];
  const drawnOutline = bands.drawn?.outline ?? null;
  const selected = bands.selectedId ? bands.here.find((here) => here.band.id === bands.selectedId) ?? null : null;

  return (
    <div ref={setRootElement} className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="bandes-communes-calque">
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} aria-hidden="true">
        <defs>
          <pattern id={patternId} width={10} height={10} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1={0} y1={0} x2={0} y2={10} stroke="var(--warning)" strokeWidth={3} strokeOpacity={0.45} />
          </pattern>
        </defs>
        {bands.here.map((here) => (
          <polygon key={here.band.id} data-testid="bande-commune" data-comptee={here.countedHere ? "ici" : "ailleurs"}
            points={points(here.outline, width, height)} fill={`url(#${patternId})`} fillOpacity={here.countedHere ? 0.45 : 1}
            stroke="var(--warning)" strokeWidth={selected?.band.id === here.band.id ? 3 : 2} strokeDasharray={here.countedHere ? "8 5" : undefined} />
        ))}
        {excluded.map((piece, index) => (
          <polyline key={index} data-testid="bande-commune-part-exclue" points={points(piece, width, height)} fill="none"
            stroke="var(--trace-halo)" strokeWidth={2} strokeDasharray="4 4" strokeLinecap="butt" />
        ))}
        {drawnOutline ? <polygon data-testid="bande-commune-tracee" points={points(drawnOutline, width, height)} fill={`url(#${patternId})`}
          stroke="var(--warning)" strokeWidth={2.5} strokeDasharray="7 6" /> : null}
        {draft && draft.length >= 2 ? (drawing?.mode === "rectangle"
          ? <polygon data-testid="bande-commune-brouillon" points={points(draft, width, height)} fill="var(--warning-subtle)" fillOpacity={0.4}
            stroke="var(--warning)" strokeWidth={2} strokeDasharray="7 6" />
          : <polyline data-testid="bande-commune-brouillon" points={points(draft, width, height)} fill="none" stroke="var(--warning)"
            strokeWidth={2} strokeDasharray="7 6" />) : null}
        {(drawing?.points ?? []).map((point, index) => (
          <circle key={index} cx={point.x * width} cy={point.y * height} r={index === 0 && drawing?.mode === "polygon" ? 7 : 4}
            fill="var(--trace-halo)" stroke="var(--warning)" strokeWidth={2} />
        ))}
      </svg>
      {bands.here.map((here) => {
        const top = here.outline.reduce((best, point) => (point.y < best.y || (point.y === best.y && point.x < best.x) ? point : best), here.outline[0]!);
        return (
          <Button key={here.band.id} size="xs" variant="outline" data-testid="bande-commune-etiquette" aria-pressed={selected?.band.id === here.band.id}
            disabled={drawingOn || handTool !== null}
            className={cn("pointer-events-auto absolute h-auto max-w-80 truncate border-warning-border bg-warning-subtle px-2 py-1",
              "text-left text-xs font-medium text-warning-foreground shadow-sm hover:bg-warning-light pointer-coarse:py-2")}
            style={{ left: top.x * width + 4, top: top.y * height + 4 }}
            onClick={(event) => {
              event.stopPropagation();
              bands.select(selected?.band.id === here.band.id ? null : here.band.id);
            }}>
            {here.label}
          </Button>
        );
      })}
      {selected && !drawingOn && !handTool ? (() => {
        const top = selected.outline.reduce((best, point) => (point.y < best.y || (point.y === best.y && point.x < best.x) ? point : best), selected.outline[0]!);
        const other = selected.band.sides[selected.side === 0 ? 1 : 0];
        return (
          <div role="group" aria-label={selected.label} data-testid="bande-commune-choisie"
            className="pointer-events-auto absolute flex flex-wrap items-center gap-1 rounded-control border border-border bg-surface p-1 text-xs shadow-md"
            style={{ left: top.x * width + 4, top: top.y * height + 32 }}>
            {bands.canEdit ? (
              <>
                <Button size="xs" variant="outline" className="pointer-coarse:h-11"
                  onClick={() => bands.setCounted(selected.band.id, selected.countedHere ? (selected.side === 0 ? 1 : 0) : selected.side)}>
                  {selected.countedHere ? `Compter sur ${other.name}` : "Compter ici"}
                </Button>
                <Button size="xs" variant="outline" className="pointer-coarse:h-11" onClick={() => bands.remove(selected.band.id)}>Retirer la bande</Button>
              </>
            ) : null}
            <Button size="xs" variant="ghost" className="pointer-coarse:h-11" onClick={() => bands.select(null)}>Fermer</Button>
          </div>
        );
      })() : null}
      {drawingOn ? (
        <div ref={surface} role="group" tabIndex={0} aria-label="Tracer la bande commune" aria-describedby={helpId} data-testid="bande-commune-surface"
          className="pointer-events-auto absolute inset-0 cursor-crosshair focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onPointerMove={onPointerMove} onPointerLeave={() => bands.hoverAt(null)} onKeyDown={onKeyDown}
          onPointerDown={(event) => { if (event.pointerType === "pen") event.stopPropagation(); }}>
          <p id={helpId} className="sr-only">
            {drawing?.mode === "rectangle" ? "Touchez deux coins opposés de la bande. Échap annule."
              : "Touchez chaque sommet de la bande, puis le premier ou Entrée pour la fermer. Retour arrière reprend le dernier sommet, Échap annule."}
          </p>
        </div>
      ) : null}
    </div>
  );
}
