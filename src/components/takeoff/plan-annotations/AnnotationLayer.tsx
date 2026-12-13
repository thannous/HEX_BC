"use client";

import { useEffect, useRef, useState } from "react";

import { usePlanPointers } from "@/components/plan-traces/usePlanPointers";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import type { Annotation } from "@/lib/takeoff/plan-annotations/contracts";
import { annotationNames, finishAnnotation, moveAnnotation, newAnnotation, onSheet } from "@/lib/takeoff/plan-annotations/geometry";
import type { PlanPointerIntent, PlanPointerSample } from "@/lib/takeoff/plan-pointer-arbitration";
import type { PlanTracePoint as Point } from "@/lib/takeoff/plan-traces/contracts";
import { cn } from "@/lib/utils";

import { AnnotationLabel, DrawnAnnotation } from "./AnnotationDrawing";
import { AnnotationInput } from "./AnnotationInput";
import { useAnnotations, type AnnotationState } from "./AnnotationScope";

type Gesture =
  | { kind: "erase"; ids: Set<string>; original: Annotation[] }
  | { kind: "move"; original: Annotation; origin: Annotation; at: Point; preview: Annotation }
  | { kind: "create"; preview: Annotation; noteAtStart?: string };

export function AnnotationLayer({ frame, navigating = true }: { frame: ItemDetailPageFrame; navigating?: boolean }) {
  const annotations = useAnnotations();
  if (!annotations?.editor || annotations.page !== frame.page) return null;
  return <Surface key={annotations.key} frame={frame} model={annotations} navigating={navigating} />;
}

function Surface({ frame, model, navigating }: { frame: ItemDetailPageFrame; model: AnnotationState; navigating: boolean }) {
  const { marks, tool, selected, draft, setDraft } = model;
  // A keyboard shortcut can arm a measurement before the palette's close
  // effect runs. The annotation layer must yield the very first press.
  const active = model.active && navigating;
  const root = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const [preview, show] = useState<Gesture | null>(null);
  const { size, scale, hold } = frame;
  const width = size.width * scale, height = size.height * scale;
  const drawing = active && !draft;
  function reset() {
    gesture.current = null;
    show(null);
  }
  useEffect(() => {
    reset();
    if (drawing) hold?.();
  }, [drawing, tool, hold]);

  // The frame already owns navigation, including pinch takeover. Only a
  // drawing pointer is stopped here. Samples use the live, transformed sheet.
  function onIntent(intent: PlanPointerIntent) {
    if (intent.type === "stroke-cancel") { reset(); return; }
    if (!drawing || !root.current || !("at" in intent || intent.type === "stroke-move")) return;
    if (intent.type === "hover" || intent.type === "zoom" || intent.type === "tap") return;
    const rect = root.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const point = (at: PlanPointerSample) => onSheet(at.x / rect.width, at.y / rect.height);
    const elementAt = (at: PlanPointerSample) => {
      const element = document.elementFromPoint(rect.left + at.x, rect.top + at.y)?.closest<HTMLElement>("[data-annotation]");
      return element && root.current?.contains(element) ? element : undefined;
    };
    const hit = (at: PlanPointerSample) => elementAt(at)?.dataset.annotation;
    if (intent.type === "stroke-start") {
      const at = point(intent.at);
      if (intent.erase || tool === "erase") {
        const id = hit(intent.at);
        gesture.current = { kind: "erase", ids: new Set(id ? [id] : []), original: marks };
      } else if (tool === "select") {
        const element = elementAt(intent.at);
        const original = marks.find(mark => mark.id === element?.dataset.annotation);
        if (!original) { model.select(null); return; }
        // A label at the edge can be inset from its stored anchor. Drag from the visible centre.
        const box = "at" in original && element?.getBoundingClientRect();
        const origin = box && box.width && box.height
          ? { ...original, at: point({ x: box.left + box.width / 2 - rect.left, y: box.top + box.height / 2 - rect.top, t: 0 }) }
          : original;
        gesture.current = { kind: "move", original, origin, at, preview: original };
      } else {
        const under = tool === "ink" ? elementAt(intent.at) : null;
        gesture.current = { kind: "create", noteAtStart: under?.dataset.kind === "note" ? under.dataset.annotation : undefined,
          preview: newAnnotation(tool, at, model.color, model.weight, rect.width / size.width, model.background) };
      }
      show(gesture.current);
      return;
    }
    const current = gesture.current;
    if (!current) return;
    const samples = intent.type === "stroke-move" ? intent.samples : [intent.at];
    const last = point(samples[samples.length - 1]);
    if (current.kind === "erase") {
      for (const sample of samples) {
        const id = hit(sample);
        if (id) current.ids.add(id);
      }
    } else if (current.kind === "move") {
      const dx = last.x - current.at.x, dy = last.y - current.at.y;
      current.preview = Math.hypot(dx * rect.width, dy * rect.height) < 3 ? current.original : moveAnnotation(current.origin, dx, dy);
    } else {
      const mark = current.preview;
      if (current.noteAtStart && mark.kind === "ink" && samples.some(sample =>
        Math.hypot(sample.x - mark.points[0].x * rect.width, sample.y - mark.points[0].y * rect.height) > 5)) {
        current.noteAtStart = undefined;
      }
      if ("at" in mark) current.preview = { ...mark, at: last };
      else if (mark.kind === "arrow" || mark.kind === "box") current.preview = { ...mark, points: [mark.points[0], last] };
      else current.preview = { ...mark, points: [...mark.points, ...samples.map(point)] };
    }
    if (intent.type !== "stroke-end") { show({ ...current }); return; }
    reset();
    if (current.kind === "erase") model.remove(current.ids, current.original);
    else if (current.kind === "move") {
      model.select(current.original.id);
      if (current.preview !== current.original) model.put(current.preview, current.original);
      else if ("at" in current.original && selected?.id === current.original.id) setDraft(current.original);
    } else if (current.noteAtStart) {
      model.choose("select");
      model.select(current.noteAtStart);
    } else {
      const mark = finishAnnotation(current.preview, rect);
      if (mark && "at" in mark) setDraft(mark);
      else if (mark) model.put(mark);
    }
  }
  usePlanPointers(root, { tool: "draw", onIntent, disabled: !drawing });

  const shown = !preview || preview.kind === "erase" ? marks : preview.kind === "move"
    ? marks.map(mark => mark.id === preview.original.id ? preview.preview : mark)
    : [...marks, preview.preview];
  const props = (mark: Annotation) => ({ mark, sheet: size, scale, interactive: drawing,
    selected: selected?.id === mark.id, erasing: preview?.kind === "erase" && preview.ids.has(mark.id) });
  return <>
    <div ref={root} data-testid="annotations-feuille" data-tool={drawing ? tool : undefined} data-plan-tap-ignore=""
      className={cn("absolute left-0 top-0 select-none", active ? "z-20 pointer-events-auto touch-none" : "pointer-events-none",
        drawing && (tool === "text" ? "cursor-text" : tool === "select" ? "cursor-move" : "cursor-crosshair"))}
      style={{ width, height }} onPointerDown={event => {
        if (gesture.current || draft) event.stopPropagation();
      }} onClick={event => event.stopPropagation()}>
      <svg className="pointer-events-none absolute inset-0" width={width} height={height}
        viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden="true">
        {shown.map(mark => "points" in mark && <DrawnAnnotation key={mark.id} {...props(mark)} />)}
      </svg>
      {shown.map(mark => "at" in mark && <AnnotationLabel key={mark.id} {...props(mark)} mark={mark} readable={navigating && !active} />)}
      {active && <span className="sr-only">{annotationNames[tool]}, page {frame.page}</span>}
    </div>
    {active && draft && <AnnotationInput key={draft.id} frame={frame} mark={draft} finish={model.finish} cancel={() => setDraft(null)} />}
  </>;
}
