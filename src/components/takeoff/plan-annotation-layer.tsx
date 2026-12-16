"use client";

import { useContext, useLayoutEffect, useRef, useState } from "react";
import { roundPlanShapeBox } from "@/lib/takeoff/plan-shapes/geometry";

import { attachPlanAnnotationControls, type PlanAnnotationChoice } from "./plan-annotation-controls";
import { attachPlanAnnotationSurface, type PlanAnnotationHit } from "./plan-annotation-surface";
import { Outline } from "./plan-mark-outline";
import type { PlanMark, PlanMarkView } from "./plan-mark-view";
import { previewBox, readPlanAnnotation } from "./takeoff-plan-command";
import { TakeoffToolViewContext } from "./takeoff-tool-view";

type Props = { owner: object; visit: object; size?: PlanMarkView["size"]; mark: PlanMark | null };
type Feedback = { visit: object; hit: PlanAnnotationHit; choice: PlanAnnotationChoice | null };
const kinds = { entourer: "circle", encadrer: "rectangle", losange: "diamond" } as const;

function FeedbackLayer({ hit, choice, size }: Pick<Feedback, "hit" | "choice"> & Pick<PlanMarkView, "size">) {
  if (choice && choice.targetId === hit.id && hit.selected) {
    const { x0, y0, x1, y1 } = previewBox(size, { x: hit.x / 100, y: hit.y / 100 }, undefined, choice.taille);
    const box = roundPlanShapeBox([x0, y0, x1, y1]);
    return <svg aria-hidden="true" data-chatgpt-preview={choice.forme}
      className="pointer-events-none absolute inset-0 size-full" viewBox="0 0 1 1" preserveAspectRatio="none">
      <Outline box={box} kind={kinds[choice.forme]} stroke="var(--trace-halo)" weight={6} />
      <Outline box={box} kind={kinds[choice.forme]} stroke="var(--color-info)" weight={3} />
    </svg>;
  }
  return <span aria-hidden="true" data-chatgpt-point={hit.selected ? "selection" : "survol"}
    className="pointer-events-none absolute inset-0 overflow-hidden">
    <span className="absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-info ring-2 ring-surface"
      style={{ left: hit.x + "%", top: hit.y + "%", opacity: hit.selected ? 1 : 0.65 }} />
  </span>;
}

/** Register the full, transformed sheet. The preview never enters the editable shape or measure layers. */
export default function PlanAnnotationLayer({ owner, visit, size, mark }: Props) {
  const store = useContext(TakeoffToolViewContext);
  const anchor = useRef<HTMLSpanElement>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const ready = Boolean(size);
  const painted = useRef(ready);
  const refresh = useRef<(() => void) | null>(null);
  const unpublish = useRef<(() => void) | null>(null);

  useLayoutEffect(() => { painted.current = ready; }, [ready]);

  useLayoutEffect(() => {
    const element = anchor.current?.parentElement;
    if (!element || !store) return;
    let live = true;
    let hit: PlanAnnotationHit | null = null;
    let choice: PlanAnnotationChoice | null = null;
    const controls = attachPlanAnnotationControls(element, next => { choice = next; draw(); });
    const draw = () => { if (live) setFeedback(hit ? { visit, hit, choice } : null); };
    const sync = () => controls?.select(hit?.selected ? hit.id : null);
    const address = window.location.href;
    const surface = attachPlanAnnotationSurface(element, () => {
      if (window.location.href !== address) return null;
      return painted.current ? readPlanAnnotation(store, visit) : undefined;
    }, next => {
      hit = next;
      sync();
      draw();
    }, () => {
      stop();
      setFeedback(null);
    });
    if (!surface) { controls?.dispose(); return; }
    sync();
    let pending = 0;
    function schedule() {
      if (!live || pending) return;
      pending = requestAnimationFrame(() => { pending = 0; if (live) surface?.invalidate(); });
    }
    function onMode(event: Event) {
      if (event instanceof CustomEvent && event.detail?.active === false) surface?.clearSelection();
    }
    refresh.current = schedule;
    // Panning also updates the transform directly between React renders.
    const moves = new MutationObserver(schedule);
    moves.observe(element, { attributes: true, attributeFilter: ["style"] });
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
    resize?.observe(element);
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    document.addEventListener("oaiannotationmodechange", onMode);
    function stop() {
      if (!live) return;
      live = false;
      refresh.current = null;
      if (pending) cancelAnimationFrame(pending);
      moves.disconnect();
      resize?.disconnect();
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      document.removeEventListener("oaiannotationmodechange", onMode);
      unpublish.current?.();
      unpublish.current = null;
      controls?.dispose();
      surface?.dispose();
    }
    return stop;
  }, [store, visit]);

  // The reader publishes a new owner after repaint. Keep the surface mounted, but never offer an unpainted sheet.
  useLayoutEffect(() => {
    if (!ready || !store || !refresh.current) return;
    unpublish.current = store.publish("planAnnotation", { owner });
    return () => { unpublish.current?.(); unpublish.current = null; };
  }, [ready, store, visit, owner]);
  useLayoutEffect(() => { refresh.current?.(); }, [owner, mark, size?.width, size?.height]);
  return <>
    <span hidden ref={anchor} />
    {size && feedback?.visit === visit && <FeedbackLayer {...feedback} size={size} />}
  </>;
}
