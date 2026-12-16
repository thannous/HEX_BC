"use client";

import { useContext, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { modalDialogOpen } from "@/lib/modal-dialog";
import { broughtScale, type PlanBox } from "@/lib/takeoff/plan-bring";
import { planShapeBoxSchema, planShapeLabelSchema, type PlanShapeBox, type PlanShapeKind } from "@/lib/takeoff/plan-shapes/contracts";
import { planShapeOutline, roundPlanShapeBox } from "@/lib/takeoff/plan-shapes/geometry";

import { useAnnotations } from "./plan-annotations/AnnotationScope";
import { usePlanShapes } from "./plan-shapes/planShapesContext";
import type { PdfPageState } from "./review/usePdfPage";
import { TakeoffToolViewContext, useTakeoffToolView, type TakeoffToolViews } from "./takeoff-tool-view";

export type PlanMark = { kind: PlanShapeKind; box: PlanBox; label: string };
type Size = { width: number; height: number };
type Point = { x: number; y: number };
type Frame = { size: Size; scale: number; offset: Point; free: Size & Point };
type Owner = TakeoffToolViews["plan"] | TakeoffToolViews["atelierPlan"];
export type PlanMarkView = {
  owner: object;
  sheet: Pick<PdfPageState, "pdfPage" | "optionalContent">;
  size: Size;
  preview(mark: PlanMark | null): boolean;
  current(): PlanMark | null;
};

const shapeBox = ({ x0, y0, x1, y1 }: PlanBox) => roundPlanShapeBox([x0, y0, x1, y1]);

/** Check the whole outline in the area left by the panels, in screen pixels. Leave space for the confirmation itself. */
function markPlacement(box: PlanShapeBox, { size, scale, offset, free }: Frame) {
  const width = size.width * scale, height = size.height * scale;
  const left = offset.x + box[0] * width - free.x;
  const right = free.x + free.width - (offset.x + box[2] * width);
  const top = offset.y + box[1] * height - free.y;
  const bottom = free.y + free.height - (offset.y + box[3] * height);
  const space = Math.max(top, bottom);
  const inView = Math.min(left, right, top, bottom) >= -0.01 && space >= Math.min(48, free.height / 4);
  return { above: top > bottom, inView, maxHeight: Math.max(1, (inView ? space : free.height) - 8) };
}

// The floating workspace row (including “Plan seul”) sometimes overlaps the PDF frame.
// Only reserve the part that actually covers this frame, including after a resize or full screen.
function useBottomOverlap(visible: boolean, free?: Frame["free"]) {
  const panel = useRef<HTMLDivElement>(null);
  const [overlap, setOverlap] = useState(0);
  const edge = free ? free.y + free.height : 0;
  useLayoutEffect(() => {
    const parent = panel.current?.offsetParent;
    const row = parent?.closest("[data-workspace]")?.querySelector('[data-workspace-slot="bottom"]');
    if (!visible || !row || !parent) return;
    function update() {
      const strip = row!.getBoundingClientRect();
      const bounds = parent!.getBoundingClientRect();
      const covered = strip.height > 0 && strip.left < bounds.right && bounds.left < strip.right;
      setOverlap(covered ? Math.max(0, Math.ceil(bounds.top + edge - strip.top)) : 0);
    }
    update();
    const observer = new ResizeObserver(update);
    observer.observe(row);
    observer.observe(parent);
    return () => observer.disconnect();
  }, [visible, edge]);
  return { panel, overlap };
}

function Outline({ box, kind, stroke, weight }: { box: PlanShapeBox; kind: PlanShapeKind; stroke: string; weight: number }) {
  const shape = planShapeOutline(kind, box, 1, 1);
  const props = { fill: "none", stroke, strokeWidth: weight, vectorEffect: "non-scaling-stroke" };
  if (shape.element === "ellipse") return <ellipse {...props} cx={shape.cx} cy={shape.cy} rx={shape.rx} ry={shape.ry} />;
  if (shape.element === "rect") return <rect {...props} x={shape.x} y={shape.y} width={shape.width} height={shape.height} />;
  return <polygon {...props} points={shape.points} />;
}

type Draft = { key: string; mark: PlanMark; url: string; revision: number | null; viewer: string | null };

/** A mark follows the rendered sheet through pan and zoom. No tool can submit it as a shape or as a count. */
export function usePlanMarkView(owner: Owner | null, sheet: PlanMarkView["sheet"], frame: Frame | null,
  blocked: boolean, moving: () => boolean) {
  const store = useContext(TakeoffToolViewContext);
  const shapes = usePlanShapes();
  const annotations = useAnnotations();
  const editing = blocked || Boolean(shapes?.planTaken || shapes?.tool || shapes?.selectedId || shapes?.linking || shapes?.busy || annotations?.active);
  const key = owner && !owner.unavailable && !editing ? JSON.stringify("identity" in owner
    ? [owner.query, owner.identity] : [owner.query, owner.visitId, owner.answerRevision]) : null;
  const [draft, setDraft] = useState<Draft | null>(null);
  const now = useRef<Draft | null>(null);
  function show(next: Draft | null) {
    now.current = next;
    setDraft(next);
  }
  const revision = shapes?.canEdit && shapes.view && owner && "identity" in owner && shapes.page === owner.identity.page &&
    shapes.itemId === owner.identity.itemId ? shapes.view.pages.find(p => p.page === shapes.page)?.revision ?? 0 : null;
  const viewer = shapes?.view?.viewerId ?? null;
  useLayoutEffect(() => {
    const current = now.current;
    if (current && (current.key !== key || current.viewer && current.viewer !== viewer)) show(null);
  }, [key, viewer]);
  const ready = owner?.painted && key && frame && frame.free.width > 8 && frame.free.height > 8 && frame.scale > 0;
  function active() {
    return view !== null && store?.read().planMark === view && !moving() && !modalDialogOpen();
  }
  const view: PlanMarkView | null = ready && owner && key && frame ? {
    owner, sheet: { pdfPage: sheet.pdfPage, optionalContent: sheet.optionalContent }, size: frame.size,
    preview(mark) {
      if (!active() || mark && !planShapeBoxSchema.safeParse(shapeBox(mark.box)).success) return false;
      show(mark ? { key, mark, url: window.location.href, revision, viewer } : null);
      return true;
    },
    current: () => now.current?.key === key ? now.current.mark : null,
  } : null;
  useTakeoffToolView("planMark", view);
  const visible = ready && draft?.key === key && (!draft.viewer || draft.viewer === viewer) ? draft : null;
  useLayoutEffect(() => {
    if (!visible) return;
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || modalDialogOpen() ||
        event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable=true], [role=menu]")) return;
      event.preventDefault();
      event.stopPropagation();
      show(null);
    }
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [visible]);

  const { panel, overlap } = useBottomOverlap(!!visible, frame?.free);
  if (!visible || !frame) return { editing, drawing: null, controls: null };
  const { mark } = visible;
  const box = shapeBox(mark.box);
  const { size, scale } = frame;
  const free = { ...frame.free, height: Math.max(8, frame.free.height - overlap) };
  const { above, inView, maxHeight } = markPlacement(box, { ...frame, free });
  const current = () => now.current === visible && active() && window.location.href === visible.url;
  const reveal = () => {
    const reader = store?.read().atelierFrame;
    if (!current() || !reader || reader.owner !== owner) return;
    const fitted = Math.min(free.width / size.width, free.height / size.height);
    const target = broughtScale({ box: mark.box, page: size, area: free, fitted, ceiling: fitted * 12 });
    reader.move({ x: (box[0] + box[2]) * 50, y: (box[1] + box[3]) * 50, zoom: target / fitted });
  };
  const parsed = planShapeLabelSchema.safeParse(mark.label);
  const label = parsed.success ? parsed.data : null;
  const save = inView && shapes && viewer && viewer === visible.viewer && revision !== null && revision === visible.revision && label
    ? () => {
        if (!current()) return;
        show(null);
        shapes.pose(box, { kind: mark.kind, label, revision, viewer });
      } : null;
  return {
    editing,
    drawing: <svg role="img" aria-label={`Repère temporaire · ${mark.label}`} viewBox="0 0 1 1" preserveAspectRatio="none"
      className="pointer-events-none absolute left-0 top-0" width={size.width * scale} height={size.height * scale}>
      <Outline box={box} kind={mark.kind} stroke="var(--trace-halo)" weight={6} />
      <Outline box={box} kind={mark.kind} stroke="var(--color-info)" weight={3} />
    </svg>,
    controls: <div ref={panel} role="group" aria-label="Aperçu du repère" data-plan-mark-preview=""
      className="pointer-events-auto absolute z-10 flex w-max cursor-default flex-wrap items-center justify-center gap-1 overflow-auto rounded-control border border-border bg-surface p-1 text-xs shadow-md"
      style={{ left: free.x + free.width / 2, top: free.y + (above ? 4 : free.height - 4),
        transform: above ? "translateX(-50%)" : "translate(-50%, -100%)", maxWidth: free.width - 8, maxHeight }}
      onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}
      onKeyDown={event => event.stopPropagation()} onKeyUp={event => event.stopPropagation()}>
      <span role="status" className="min-w-0 max-w-48 truncate px-1" title={mark.label}>{inView ? "Aperçu" : "À recadrer"} · {mark.label}</span>
      <Button size="sm" type="button" variant="ghost" onClick={() => show(null)}>Effacer</Button>
      {!inView && <Button size="sm" type="button" className="h-auto min-h-8 max-w-full whitespace-normal" onClick={reveal}>Afficher le repère</Button>}
      {save && <Button size="sm" type="button" className="h-auto min-h-8 max-w-full whitespace-normal" onClick={save}>Enregistrer la forme</Button>}
    </div>,
  };
}
