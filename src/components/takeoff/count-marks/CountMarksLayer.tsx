"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type ReactElement } from "react";

import { useDirectComparison } from "./CountComparison";
import { countMarkOriginLabel } from "@/lib/takeoff/count-marks-view";
import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import type { CountMarksContextValue } from "@/components/takeoff/count-marks/countMarksContext";
import { CountZoneLayer } from "@/components/takeoff/count-marks/CountZoneReview";
import { useCountZoneReview } from "@/components/takeoff/count-marks/CountZoneReviewScope";
import { countMarkRadiusClass, countMarkShapeClass, countMarkSignText, useCompactCountMarks } from "@/components/takeoff/count-marks/CountMarkSign";
import type { ItemDetailPageFrame } from "@/components/takeoff/item-detail/ItemDetailPlanPane";
import { planDrawnArea, planNearest } from "@/components/takeoff/item-detail/usePlanLiveView";
import {
  COUNT_MARK_SHOWN_STATE_LABELS,
  COUNT_MARKS_PLAN_KEYS_HELP,
  countMarksListKey,
  inCountRegion,
  isDrawnCountMark,
  nudgeCountPoint,
  symbolSearchProposal,
  visibleCountRegion,
  type CountMarkShown,
} from "@/lib/takeoff/count-marks-view";
import { isItemDetailFieldTarget } from "@/lib/takeoff/item-detail-keys";
import { cn } from "@/lib/utils";

/**
 * The counted marks of the answer shown, over its plan's page (lot 5): each mark at its place, whatever the zoom and the
 * pan (a share of the visible page, in the page's own frame), told apart by state by its shape and its sign, not by its
 * colour alone. Only the marks of the part of the page the frame shows are drawn; the list beside is the accessible way
 * to every mark. With the focus on the plan, the keys of the list apply; in a pointing mode a cross is moved one point
 * of the page per arrow (ten with Shift), Enter places it, Escape leaves. A click places it too, a drag pans the page.
 */

/** Marks drawn at most at once: beyond, the member zooms in (the count and the list do not depend on it). */
const DRAWN_AT_MOST = 2_000;
/** A press that moved more than this, in pixels, was a pan, not a click. */
const CLICK_SLOP = 4;

function signClass(mark: CountMarkShown, active: boolean, claimed: boolean) {
  return cn(
    "text-micro shadow-sm",
    countMarkShapeClass(mark.state),
    claimed && "outline outline-2 outline-offset-1 outline-foreground-secondary",
    mark.unsaved && "ring-2 ring-primary ring-offset-1",
    active && "ring-2 ring-foreground ring-offset-2",
  );
}

function markSign(mark: CountMarkShown, { labels, loaded, active, choose, compact }: { labels: Record<string, string>;
  loaded: CountMarksContextValue["loaded"]; active: boolean; compact: boolean; choose: (markId: string, event: ReactMouseEvent) => boolean }) {
  const claimed = (mark.mark?.others ?? []).filter((other) => other.state === "retained");
  const claim = claimed.length ? ` - retenu aussi pour ${claimed.map((other) => `« ${labels[other.itemId] ?? "un autre poste"} »`).join(", ")}` : "";
  const origin = mark.mark && loaded ? countMarkOriginLabel(mark.mark, loaded.view.names, loaded.view.viewerId) : null;
  const sign = signClass(mark, active, claimed.length > 0);
  const text = countMarkSignText(mark.state);
  // Preserve the single element per mark by default. In compact mode only the sign shrinks, never its hit area.
  return (
    <span key={mark.markId} data-testid="repere" data-mark={mark.markId} data-state={mark.state} data-unsaved={String(mark.unsaved)}
      data-claimed={String(claimed.length > 0)} aria-hidden="true"
      title={`${COUNT_MARK_SHOWN_STATE_LABELS[mark.state]}${mark.unsaved ? " (non enregistré)" : ""}${claim}${origin ? " - " + origin : ""}`}
      className={cn("pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 cursor-pointer",
        active ? "z-10 size-5" : "size-4", compact ? countMarkRadiusClass(mark.state) : sign)}
      style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%` }}
      onClick={(event) => { if (choose(mark.markId, event)) event.stopPropagation(); }}>
      {compact ? <span className={cn("pointer-events-none size-full scale-75", sign)}>{text}</span> : text}
    </span>
  );
}

export function CountMarksLayer({ frame }: { frame: ItemDetailPageFrame }) {
  const marks = useCountMarks();
  const compact = useCompactCountMarks();
  const zones = useCountZoneReview();
  const helpId = useId();
  const layer = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number } | null>(null);
  const setPlanFrame = marks?.setPlanFrame;

  // The scope knows the page drawn: its size and geometry, whether its sheet is drawn, where it is laid. A pan or a zoom
  // changes none of it: the part of the page the frame shows, and how to centre or bring a mark, are read from the view as
  // it is when the member acts (a step of a gesture is never copied into the scope).
  const shownRegion = visibleCountRegion({ frame: frame.frame, offset: frame.offset, scale: frame.scale, size: frame.size });
  const given = useRef(frame);
  useLayoutEffect(() => { given.current = frame; });
  const now = useCallback(() => given.current.latest?.() ?? given.current, []);
  const centre = useCallback((point: { x: number; y: number }) => now().centre(point), [now]);
  const bring = useCallback<ItemDetailPageFrame["bring"]>((box, options) => now().bring(box, options), [now]);
  const visibleNow = useCallback(() => {
    const shown = now();
    return visibleCountRegion({ frame: shown.frame, offset: shown.offset, scale: shown.scale, size: shown.size });
  }, [now]);
  const clear = useCallback(() => {
    const shown = now();
    return visibleCountRegion({ frame: shown.free, offset: { x: shown.offset.x - shown.free.x, y: shown.offset.y - shown.free.y },
      scale: shown.scale, size: shown.size });
  }, [now]);
  const movedAt = useCallback(() => now().movedAt?.() ?? 0, [now]);
  const fittedByUser = useCallback(() => !!now().fittedByUser, [now]);
  const { free } = frame;
  const placement = `${frame.page}:${frame.size.width}x${frame.size.height}:${frame.frame.width}x${frame.frame.height}`
    + `:${free.x},${free.y},${free.width},${free.height}`;
  const canBring = Boolean(frame.bring);
  useEffect(() => {
    setPlanFrame?.({ page: frame.page, size: frame.size, geometry: frame.geometry, centre, bring: canBring ? bring : undefined, visible: visibleNow,
      clear, movedAt, placement, painted: frame.painted, drawing: frame.drawing, fittedByUser });
  }, [bring, canBring, centre, clear, fittedByUser, frame.drawing, frame.geometry, frame.page, frame.painted, frame.size, movedAt, placement,
    setPlanFrame, visibleNow]);
  // A pointing mode takes the keyboard on the plan, wherever it was started from (the toolbar, the list).
  const pointing = marks?.mode.kind !== undefined && marks.mode.kind !== "idle";
  useEffect(() => {
    if (pointing) layer.current?.focus({ preventScroll: true });
  }, [pointing]);
  useEffect(() => () => setPlanFrame?.(null), [setPlanFrame]);

  // A pan or a zoom only changes which marks are drawn, never how one is drawn (its place is a share of the page): each
  // mark's sign is made once and handed back as is, so React skips the marks a move leaves unchanged.
  const markLoaded = marks?.loaded;
  const labels = marks?.itemLabels;
  const activeMark = marks?.activeId;
  const select = marks?.select;
  const compare = useDirectComparison();
  const signOf = useMemo(() => {
    const signs = new WeakMap<CountMarkShown, ReactElement>();
    const choose = (markId: string, event: ReactMouseEvent) => {
      if (pointing) return false;
      const start = press.current;
      press.current = null;
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP) return true;
      select?.(markId, { centre: false, inspect: !compare });
      compare?.(markId);
      layer.current?.focus({ preventScroll: true });
      return true;
    };
    return (mark: CountMarkShown) => {
      const made = signs.get(mark) ?? markSign(mark, {
        labels: labels ?? {}, loaded: markLoaded ?? null, active: mark.markId === activeMark, choose, compact,
      });
      signs.set(mark, made);
      return made;
    };
  }, [activeMark, compact, compare, labels, markLoaded, pointing, select]);

  if (!marks || marks.status !== "ready") return null;
  const { shown, mode, activeId, loaded } = marks;
  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  const region = shownRegion;
  // A small margin: a mark half out of the frame is still drawn.
  const margin = region ? { x0: region.x0 - 0.01, y0: region.y0 - 0.01, x1: region.x1 + 0.01, y1: region.y1 + 0.01 } : null;
  const visible = margin ? shown.filter((mark) => isDrawnCountMark(mark) && inCountRegion(mark, margin)) : [];
  const drawn = visible.slice(0, DRAWN_AT_MOST);
  // Around the frame too (the page off it included), the closest within what is left of the ceiling: a pan shows them
  // before the view is drawn again, and draws it again once it reaches those left out (in sight, past the ceiling).
  const around = visibleCountRegion({ ...planDrawnArea(frame), scale: frame.scale, size: frame.size });
  const nearby = planNearest(visible.length > DRAWN_AT_MOST ? visible.slice(DRAWN_AT_MOST) : around ? shown.filter((mark) => isDrawnCountMark(mark)
    && !(margin && inCountRegion(mark, margin)) && inCountRegion(mark, around)) : [], frame, DRAWN_AT_MOST - drawn.length);
  const total = loaded?.view.total ?? 0;
  const active = activeId && frame.drawing?.answerId === marks.answer?.answerId && !marks.pointingBlocked
    ? shown.find(({ markId }) => markId === activeId)?.mark ?? marks.removed?.marks.find(({ markId }) => markId === activeId) : null;
  const box = symbolSearchProposal(active)?.box;

  const pointAt = (event: ReactMouseEvent) => {
    const box = layer.current?.getBoundingClientRect();
    if (!box || !(box.width > 0) || !(box.height > 0)) return null;
    const x = (event.clientX - box.left) / box.width;
    const y = (event.clientY - box.top) / box.height;
    return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
  };

  const onClick = (event: ReactMouseEvent) => {
    const start = press.current;
    press.current = null;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > CLICK_SLOP) return;
    if (mode.kind === "idle") return;
    const point = pointAt(event);
    if (point) marks.place(point);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget && isItemDetailFieldTarget(event.target)) return;
    if (mode.kind !== "idle") {
      if (event.nativeEvent.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        marks.cancelMode();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        marks.place();
        return;
      }
      const next = nudgeCountPoint(mode.point, event, frame.size);
      if (next) {
        event.preventDefault();
        marks.movePointer(next);
        frame.centre(next);
      }
      return;
    }
    if (zones?.onKey(event)) return;
    const action = countMarksListKey({ key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
      shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing }, false);
    if (!action) return;
    event.preventDefault();
    switch (action.kind) {
      case "step": marks.step(action.step); break;
      case "edge": marks.step(action.to); break;
      case "retain": marks.decide("retain"); break;
      case "restore": marks.decide("restore"); break;
      case "remove": marks.openDialog("remove"); break;
      case "reattribute": marks.openDialog("reattribute"); break;
      case "move": marks.startMove(); break;
      case "add": marks.startAdd(); break;
      case "verify": marks.verifyPage(); break;
    }
  };

  const label = `Repères sur le plan, page ${frame.page} : ${drawn.length} dessinés dans la zone visible, `
    + `${loaded?.marks.length ?? 0} chargés, ${total} au total`;
  return (
    <div ref={layer} role="group" tabIndex={0} aria-label={label} aria-describedby={helpId} data-testid="reperes-calque"
      data-drawn={drawn.length} data-mode={mode.kind} data-plan-drawn={nearby.drawn}
      className={cn("absolute left-0 top-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        mode.kind !== "idle" && "cursor-crosshair")}
      style={{ width, height }}
      onPointerDown={(event) => { press.current = { x: event.clientX, y: event.clientY }; }}
      onClick={onClick} onKeyDown={onKeyDown}>
      <p id={helpId} className="sr-only">{COUNT_MARKS_PLAN_KEYS_HELP}</p>
      {[...drawn, ...nearby.kept].map(signOf)}
      <CountZoneLayer />
      {box ? (
        <span aria-hidden="true" data-testid="symbol-review-outline" data-mark={activeId}
          className="pointer-events-none absolute rounded-tag border-2 border-primary"
          style={{ left: `${box[0] * 100}%`, top: `${box[1] * 100}%`,
            width: `${(box[2] - box[0]) * 100}%`, height: `${(box[3] - box[1]) * 100}%` }} />
      ) : null}
      {mode.kind !== "idle" ? (
        <span data-testid="reperes-reticule" aria-hidden="true"
          className="pointer-events-none absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-primary"
          style={{ left: `${mode.point.x * 100}%`, top: `${mode.point.y * 100}%` }}>
          <span className="absolute left-1/2 top-0 h-full w-px -translate-x-1/2 bg-primary" />
          <span className="absolute left-0 top-1/2 h-px w-full -translate-y-1/2 bg-primary" />
        </span>
      ) : null}
      {visible.length > drawn.length ? (
        <p className="pointer-events-none absolute left-2 top-2 rounded-tag bg-surface/90 px-2 py-1 text-xs text-foreground-secondary">
          {visible.length} repères dans la zone : zoomez pour les voir tous.
        </p>
      ) : null}
    </div>
  );
}
