"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent, type SVGAttributes } from "react";

import { acceptPlanContact } from "@/components/plan-traces/usePlanPointers";
import { useHandStrokes } from "@/components/takeoff/hand-measures/HandStrokeMenu";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { usePlanTargetPress } from "@/components/takeoff/usePlanTargetPress";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { nudgeCountPoint, visibleCountRegion } from "@/lib/takeoff/count-marks-view";
import { isCoarsePointer, PLAN_HIT_WIDTH, sheetPointIn } from "@/lib/takeoff/plan-pointer-arbitration";
import { PLAN_SHAPE_LIMITS, type PlanShapeBox, type PlanShapeKind, type PlanShapeView } from "@/lib/takeoff/plan-shapes/contracts";
import { planShapeBoxAround, planShapeBoxFromDrag, planShapeOutline, type PlanShapePoint } from "@/lib/takeoff/plan-shapes/geometry";
import { planTraceDash, type PlanTraceStroke } from "@/lib/takeoff/plan-traces/hand-stroke-style";
import { cn } from "@/lib/utils";

import { PLAN_SHAPE_SENTENCES } from "./PlanShapesScope";
import { usePlanShapes } from "./planShapesContext";

/**
 * The shapes of the plan's page the poste shown sees (« à rattacher » and its own), and the surface the shape tool takes
 * the pointer on. With the tool on, a drag from one corner to the other poses the shape of the kind chosen (a circle stays
 * round on paper), a tap poses one of about two centimetres where it lands; the surface keeps the pointer while it is
 * drawn, so the plan neither pans nor hears a tap. Once a pen has been seen, a finger only moves the plan, as with the
 * hand measures. From the keyboard, the arrows move a pointer (ten points with Shift), Enter or Space poses a shape there,
 * Escape leaves the tool. With the tool off, a tap on a shape's outline or on its label selects it: its card names it,
 * says its poste or that it is « à rattacher », renames it and removes it. Its interior stays transparent to the plan.
 * In selection mode the rail handles a tap there after marks and other targets. A shape « à rattacher » is drawn dashed,
 * a shape linked to the poste in the member's own pattern; both in the member's colour and weight for shapes.
 */

export const PLAN_SHAPE_KIND_NAMES: Record<PlanShapeKind, string> = { circle: "Cercle", diamond: "Losange", rectangle: "Rectangle" };

const HALO = "var(--trace-halo)";
const SELECTION = "var(--trace-selection)";
/** Under this move on screen, in pixels, a press is a tap. */
const DRAG_SLOP = 4;
const UNLINKED_DASH = "8 5";

/** What a screen reader hears of a shape: its kind, its label, its poste or that it is still to link. */
export function describePlanShape(shape: PlanShapeView, poste: string | null) {
  const label = shape.label ? ` « ${shape.label} »` : "";
  return `${PLAN_SHAPE_KIND_NAMES[shape.kind]}${label}, ${poste ? `rattaché au poste ${poste}` : "à rattacher"}`;
}

type OutlineProps = { kind: PlanShapeKind; box: PlanShapeBox; width: number; height: number }
  & Omit<SVGAttributes<SVGElement>, "width" | "height"> & { "data-testid"?: string; "data-shape"?: string };

function Outline({ kind, box, width, height, ...rest }: OutlineProps) {
  const outline = planShapeOutline(kind, box, width, height);
  if (outline.element === "ellipse") return <ellipse cx={outline.cx} cy={outline.cy} rx={outline.rx} ry={outline.ry} {...rest} />;
  if (outline.element === "polygon") return <polygon points={outline.points} {...rest} />;
  return <rect x={outline.x} y={outline.y} width={outline.width} height={outline.height} {...rest} />;
}

/** A shape as the plan draws it: a paper halo under its line, the selection's dashed outline around it when chosen. */
function DrawnShape({ kind, box, width, height, stroke, dashed, selected, testId, shapeId }: {
  kind: PlanShapeKind; box: PlanShapeBox; width: number; height: number; stroke: PlanTraceStroke; dashed: boolean; selected: boolean;
  testId: string; shapeId?: string;
}) {
  const common = { kind, box, width, height, fill: "none", strokeLinejoin: "round" as const };
  return (
    <g data-testid={testId} data-shape={shapeId} data-kind={kind} data-dashed={dashed || undefined}>
      {selected ? <Outline {...common} stroke={SELECTION} strokeWidth={stroke.width + 10} strokeDasharray="4 4" strokeOpacity={0.55} /> : null}
      <Outline {...common} stroke={HALO} strokeWidth={stroke.width + 4} strokeOpacity={0.85} />
      {/* Round caps, as the tracés have them: the zero-length dashes of « Pointillés » are their dots. */}
      <Outline {...common} stroke={stroke.colour} strokeWidth={stroke.width} strokeLinecap="round"
        strokeDasharray={dashed ? UNLINKED_DASH : planTraceDash(stroke.pattern, stroke.width)} />
    </g>
  );
}

/**
 * The card of the shape selected: what it is, its poste, its label to change; « Rattacher… » (« Changer de poste… » and
 * « Détacher » once linked), « Compter cette forme » on the poste shown counted in pieces (or that it is counted), « Retirer ».
 */
function ShapeCard({ shape, poste, at }: { shape: PlanShapeView; poste: string | null; at: { left: number; top: number } }) {
  const shapes = usePlanShapes();
  const [draft, setDraft] = useState(shape.label ?? "");
  const input = useRef<HTMLInputElement>(null);
  const naming = Boolean(shapes?.naming);
  const changed = (draft.trim() || null) !== shape.label;
  const setLabelChanged = shapes?.setLabelChanged;
  useLayoutEffect(() => {
    if (!changed || !setLabelChanged) return;
    setLabelChanged(true);
    return () => setLabelChanged(false);
  }, [changed, setLabelChanged]);
  useEffect(() => {
    if (naming) input.current?.focus({ preventScroll: true });
  }, [naming]);
  if (!shapes) return null;
  const frozen = shapes.frozen(shape);
  const editable = shapes.canEdit && !frozen;
  const counting = shapes.countState(shape);
  const save = () => {
    if (!changed || shapes.busy) return;
    void shapes.rename(shape.id, draft);
  };
  return (
    <div role="group" aria-label={`${describePlanShape(shape, poste)}, sélectionné`} data-testid="formes-forme-choisie"
      className="pointer-events-auto absolute z-10 flex w-72 max-w-[calc(100vw-2rem)] -translate-x-1/2 translate-y-3 flex-col gap-2 rounded-control border border-border bg-surface p-2 text-xs shadow-md"
      style={at}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        shapes.select(null);
      }}>
      <p className="px-1">
        <span className="font-medium">{PLAN_SHAPE_KIND_NAMES[shape.kind]}</span>
        {" · "}
        {poste ? <>Poste <span className="font-medium">{poste}</span></> : <span data-testid="formes-a-rattacher">À rattacher</span>}
      </p>
      {editable ? (
        <form className="flex items-center gap-1" onSubmit={(event) => { event.preventDefault(); save(); }}>
          <Input ref={input} size="sm" value={draft} maxLength={PLAN_SHAPE_LIMITS.label} aria-label="Libellé de la forme"
            placeholder="Libellé (facultatif)" className="flex-1 pointer-coarse:h-11" data-testid="formes-libelle"
            onChange={(event) => setDraft(event.currentTarget.value)} />
          <Button type="submit" size="xs" variant="outline" className="pointer-coarse:h-11" disabled={!changed || shapes.busy}>Enregistrer</Button>
        </form>
      ) : shape.label ? <p className="px-1">« {shape.label} »</p> : null}
      {frozen ? <p className="px-1 text-muted-foreground">{PLAN_SHAPE_SENTENCES.frozen}</p> : null}
      {counting === "counted" ? (
        <p className="px-1 text-muted-foreground" data-testid="formes-comptee">Comptée : un repère retenu du poste est dans la forme.</p>
      ) : counting === "proposed" || counting === "partial" ? (
        <p className="px-1 text-muted-foreground" data-testid="formes-comptage">
          {counting === "proposed" ? PLAN_SHAPE_SENTENCES.proposedInside : PLAN_SHAPE_SENTENCES.partial}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-1">
        {editable ? (
          <>
            <Button size="xs" variant="outline" className="pointer-coarse:h-11" disabled={shapes.busy} onClick={() => shapes.askLink(shape.id)}>
              {poste ? "Changer de poste…" : "Rattacher…"}
            </Button>
            {poste ? (
              <Button size="xs" variant="outline" className="pointer-coarse:h-11" disabled={shapes.busy}
                onClick={() => void shapes.attach(shape.id, null).then((written) => { if (!written.ok) shapes.inform(written.message); })}>
                Détacher
              </Button>
            ) : null}
            {counting === "count" ? (
              <Button size="xs" variant="outline" className="pointer-coarse:h-11" onClick={() => shapes.count(shape.id)}>Compter cette forme</Button>
            ) : null}
            <Button size="xs" variant="outline" className="pointer-coarse:h-11" disabled={shapes.busy} onClick={() => shapes.remove(shape.id)}>
              Retirer
            </Button>
          </>
        ) : null}
        <Button size="xs" variant="ghost" className="pointer-coarse:h-11" onClick={() => shapes.select(null)}>Fermer</Button>
      </div>
    </div>
  );
}

export function PlanShapesLayer({ frame }: { frame: ItemDetailPageFrame }) {
  const shapes = usePlanShapes();
  const strokes = useHandStrokes();
  const helpId = useId();
  const surface = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; x: number; y: number; point: PlanShapePoint; at: number } | null>(null);
  const erasing = Boolean(shapes?.erasing);
  const { press, over } = usePlanTargetPress(erasing, frame.pinchedSince);
  const [preview, setPreview] = useState<{ from: PlanShapePoint; to: PlanShapePoint } | null>(null);
  const [pointer, setPointer] = useState<PlanShapePoint | null>(null);
  const setFrame = shapes?.setFrame;

  // The scope knows the page drawn: its size and geometry. The screen's scale is read from the view as it is drawn when
  // it is needed (a step of a pan or a zoom is never copied into the scope).
  const given = useRef(frame);
  useLayoutEffect(() => { given.current = frame; });
  const now = useCallback(() => given.current.latest?.() ?? given.current, []);
  const scaleNow = useCallback(() => now().scale, [now]);
  useEffect(() => {
    setFrame?.({ page: frame.page, size: frame.size, geometry: frame.geometry, scale: scaleNow });
  }, [frame.geometry, frame.page, frame.size, scaleNow, setFrame]);
  useEffect(() => () => setFrame?.(null), [setFrame]);

  const tool = Boolean(shapes?.tool);
  const selectedId = shapes?.selectedId ?? null;
  // The plan stays where it is when the tool turns on or a card appears: a folding panel no longer re-fits it under the hand.
  const cardShown = tool || erasing || Boolean(shapes?.notice) || selectedId !== null;
  const hold = frame.hold;
  useEffect(() => {
    if (cardShown) hold?.();
  }, [cardShown, hold]);
  // The tool takes the keyboard on the plan, wherever it was turned on from (the toolbar, a key); off, its drawing goes.
  useEffect(() => {
    if (tool) surface.current?.focus({ preventScroll: true });
    else {
      drag.current = null;
      setPreview(null);
      setPointer(null);
    }
  }, [tool]);

  if (!shapes || shapes.status !== "ready") return null;
  const view = shapes.view;

  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  const stroke = strokes.shape;
  const posteOf = (shape: PlanShapeView) => (shapes.unlinked(shape) || !shape.itemId ? null
    : view?.postes[shape.itemId] ?? "sans désignation");

  const pointAt = (event: ReactPointerEvent<HTMLDivElement>): PlanShapePoint =>
    sheetPointIn(event.currentTarget.getBoundingClientRect(), event);
  const poseAt = (point: PlanShapePoint) => shapes.pose(planShapeBoxAround(point, frame.size));

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // A second finger: the shape being drawn was a pinch's start, not a shape.
    if (!event.isPrimary) {
      drag.current = null;
      setPreview(null);
      return;
    }
    // Once a pen is in use a finger only moves the plan; a button other than the main one is the plan's too.
    if (event.button !== 0 || !acceptPlanContact(event.pointerType)) return;
    event.stopPropagation();
    const point = pointAt(event);
    drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, point, at: event.timeStamp };
    setPreview({ from: point, to: point });
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const down = drag.current;
    if (!down || down.pointerId !== event.pointerId) return;
    setPreview({ from: down.point, to: pointAt(event) });
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const down = drag.current;
    if (!down || down.pointerId !== event.pointerId) return;
    event.stopPropagation();
    drag.current = null;
    setPreview(null);
    // A finger that ended a pinch poses nothing.
    if (event.pointerType === "touch" && frame.pinchedSince?.(down.at)) return;
    const to = pointAt(event);
    const dragged = Math.hypot(event.clientX - down.x, event.clientY - down.y) >= DRAG_SLOP;
    const box = dragged ? planShapeBoxFromDrag(down.point, to, shapes.kind, frame.size) : null;
    // A tap, or a drag too short on paper to be a shape, poses one of the default size where it began.
    if (box) shapes.pose(box);
    else poseAt(down.point);
  };
  const dropDrag = () => {
    drag.current = null;
    setPreview(null);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    const shown = now();
    const region = visibleCountRegion({ frame: shown.frame, offset: shown.offset, scale: shown.scale, size: shown.size });
    const from = pointer ?? (region ? { x: (region.x0 + region.x1) / 2, y: (region.y0 + region.y1) / 2 } : { x: 0.5, y: 0.5 });
    if (event.key === "Escape") {
      handled();
      shapes.setTool(false);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      handled();
      // A key held repeats: once is what was asked.
      if (!event.repeat) poseAt(from);
      return;
    }
    const next = nudgeCountPoint(from, event, frame.size);
    if (!next) return;
    handled();
    setPointer(next);
    frame.centre(next);
  };

  // The eraser reuses the visible outlines and labels, never an entire bounding box.
  const targetsOn = erasing || (!tool && !shapes.planTaken);
  const hitWidth = isCoarsePointer() ? PLAN_HIT_WIDTH.coarse : PLAN_HIT_WIDTH.fine;
  const editable = (shape: PlanShapeView) => shapes.canEdit && !shapes.eraserUnavailable && !shapes.frozen(shape);
  const target = (shape: PlanShapeView) => press(shape, () => {
    if (erasing) shapes.remove(shape.id);
    else shapes.select(shape.id === shapes.selectedId ? null : shape.id);
  }, !erasing || editable(shape));

  const selected = selectedId ? shapes.shapes.find((shape) => shape.id === selectedId) ?? null : null;
  const previewBox = preview ? planShapeBoxFromDrag(preview.from, preview.to, shapes.kind, frame.size, 0) : null;
  const kindName = PLAN_SHAPE_KIND_NAMES[shapes.kind];

  return (
    <div className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="formes-calque" data-tool={erasing ? "gomme" : tool ? "forme" : "aucun"}>
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} role="img"
        aria-label={shapes.shapes.length ? `Formes du plan : ${shapes.shapes.map((shape) => describePlanShape(shape, posteOf(shape))).join(" ; ")}`
          : "Aucune forme sur cette page"}>
        {shapes.shapes.map((shape) => (
          <DrawnShape key={shape.id} kind={shape.kind} box={shape.box} width={width} height={height} stroke={stroke}
            dashed={shapes.unlinked(shape)} selected={shape.id === selectedId} testId="formes-forme" shapeId={shape.id} />
        ))}
        {previewBox ? (
          <DrawnShape kind={shapes.kind} box={previewBox} width={width} height={height} stroke={stroke} dashed selected={false} testId="formes-apercu" />
        ) : null}
        {targetsOn ? shapes.shapes.map((shape) => (
          <Outline key={shape.id} kind={shape.kind} box={shape.box} width={width} height={height} data-testid="formes-cible" data-shape={shape.id}
            className={erasing && !editable(shape) ? "cursor-not-allowed" : "cursor-pointer"} fill="none"
            stroke={over === shape.id ? "var(--color-danger)" : "transparent"} strokeOpacity={0.45}
            strokeWidth={hitWidth} strokeLinejoin="round" pointerEvents="stroke" aria-hidden="true" {...target(shape)} />
        )) : null}
      </svg>
      {/* Each shape's label above it, at its top's middle: a button that selects the shape where no tool has the plan, so
          the keyboard reaches every shape too (a shape without a label shows its button only when it has the focus). */}
      {shapes.shapes.map((shape) => {
        const at = { left: ((shape.box[0] + shape.box[2]) / 2) * width, top: shape.box[1] * height };
        const locked = erasing && !editable(shape);
        const description = describePlanShape(shape, posteOf(shape));
        const chip = "absolute -translate-x-1/2 -translate-y-full -mt-1 max-w-48 truncate whitespace-nowrap rounded-control border px-1 text-xs";
        if (!targetsOn) {
          return shape.label ? (
            <span key={shape.id} aria-hidden="true" className={cn(chip, "border-border bg-surface/90")} style={at}>{shape.label}</span>
          ) : null;
        }
        return (
          // eslint-disable-next-line mergeone/no-raw-primitive -- a label laid on the plan's sheet at its shape, sized to its words: no house button sits there.
          <button key={shape.id} type="button" data-testid="formes-etiquette" data-shape={shape.id}
            aria-label={erasing ? `Retirer la forme · ${description}` : description} aria-pressed={erasing ? undefined : shape.id === selectedId}
            aria-disabled={locked || undefined}
            className={cn(chip, "pointer-events-auto outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2",
              locked ? "cursor-not-allowed" : "cursor-pointer", over === shape.id && "ring-2 ring-danger",
              shape.label ? "border-border bg-surface/90" : erasing
                ? "pointer-events-none bg-surface opacity-0 focus-visible:opacity-100"
                : "size-5 border-transparent p-0 opacity-0 focus-visible:opacity-100 focus-visible:bg-surface")}
            style={at} {...target(shape)}>
            {shape.label ?? (erasing ? PLAN_SHAPE_KIND_NAMES[shape.kind] : "")}
          </button>
        );
      })}
      {tool ? (
        <div ref={surface} role="group" tabIndex={0} aria-label={`${kindName} à poser, page ${frame.page}`} aria-describedby={helpId}
          data-testid="formes-surface"
          className="pointer-events-auto absolute inset-0 touch-none select-none cursor-crosshair focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={dropDrag}
          onLostPointerCapture={dropDrag} onKeyDown={onKeyDown}>
          <p id={helpId} className="sr-only">
            Glissez d’un coin à l’autre pour poser la forme, ou touchez le plan pour en poser une de taille courante. Au clavier, déplacez la cible avec les flèches et posez la forme avec Entrée. Échap quitte l’outil.
          </p>
          {pointer ? (
            <span data-testid="formes-reticule" aria-hidden="true"
              className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary"
              style={{ left: `${pointer.x * 100}%`, top: `${pointer.y * 100}%` }}>
              <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-primary" />
              <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-primary" />
            </span>
          ) : null}
        </div>
      ) : null}
      {selected ? (
        <ShapeCard key={selected.id} shape={selected} poste={posteOf(selected)}
          at={{ left: ((selected.box[0] + selected.box[2]) / 2) * width, top: selected.box[3] * height }} />
      ) : null}
    </div>
  );
}
