"use client";

import { CheckCheck } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";

import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { useCountSymbolSearch } from "@/components/takeoff/count-marks/CountSymbolSearch";
import { useHandMeasures } from "@/components/takeoff/hand-measures/handMeasuresContext";
import { anotherPlanToolActive } from "@/components/takeoff/identical-symbols/IdenticalSymbolsLayer";
import { usePlanLayers } from "@/components/takeoff/plan-layers/PlanLayersScope";
import { Button } from "@/components/ui/button";
import { WorkspaceToolAction, WorkspaceToolButton } from "@/components/workspace";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import {
  ALREADY_TAKEN_WORDS as WORDS, alreadyTakenKey, alreadyTakenOnPage, alreadyTakenSaying, alreadyTakenSummary, readAlreadyTaken,
  subscribeAlreadyTaken, writeAlreadyTaken, type AlreadyTakenPage,
} from "@/lib/takeoff/already-taken";
import { PLAN_POINTER_SLOP } from "@/lib/takeoff/plan-pointer-arbitration";
import type { PlanLayerPoint } from "@/lib/takeoff/plan-layers/contracts";

import type { ItemDetailPageFrame } from "./ItemDetailPlanPane";

/**
 * « Déjà pris » (already-taken.ts) over the plan of a poste's detail: what other postes already took on the page shown,
 * retained marks and tracés, in one neutral grey, laid above the highlight's veil and under the poste's own elements
 * (which keep their look). The sheet's layers (PlanLayersScope) read the page once, and again after a mark's or a
 * tracé's command. Everything is drawn in one SVG: one path for every mark's disc, one for their ticks, one line per
 * tracé; no state per element. A touch, a pen's tap or a click on a grey element (a finger's reach around a mark, a
 * line's width along a tracé) says which poste took it and what it took on the page, with « Ouvrir le poste »; a mouse
 * hovering one says it without a click. A press that slid is the plan's (it pans). While another tool of the plan takes
 * the presses (a mark placed, a tracé, a search), the grey stays drawn, so what is taken still shows while counting,
 * but takes no press. The toggle (on by default) is kept per device and member.
 */

/** The member's choice on this device, and how to change it. Read on the server and at hydration as the default. */
export function useAlreadyTaken() {
  const user = useOptionalUserContext();
  const key = alreadyTakenKey({ tenantId: user?.tenantId, userId: user?.profile?.id });
  const on = useSyncExternalStore(subscribeAlreadyTaken, () => readAlreadyTaken(key), () => true);
  const change = useCallback((next: boolean) => writeAlreadyTaken(key, next), [key]);
  return { on, change };
}

/** The toolbar's toggle (under 64rem a worded action, from 64rem an icon of the rail), beside « Surbrillance du poste ». */
export function AlreadyTakenToggle({ rail = false }: { rail?: boolean }) {
  const { on, change } = useAlreadyTaken();
  const toggle = () => change(!on);
  return rail
    ? <WorkspaceToolButton label={WORDS.tool} icon={<CheckCheck />} pressed={on} onClick={toggle} />
    : <WorkspaceToolAction icon={<CheckCheck aria-hidden="true" />} pressed={on} compactLabel onClick={toggle}>{WORDS.tool}</WorkspaceToolAction>;
}

const coarse = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

const GREY = "var(--color-muted-foreground)";
const HALO = "var(--trace-halo)";
/** On screen, in CSS pixels: a mark's disc, how far around it a press reaches it (a finger's, 44 px across), a line's. */
const DISC = 6;
/** The ring around a mark of the poste shown that another poste retained: outside its 16 px sign. */
const CONTESTED = 13;
const REACH = { fine: 10, coarse: 22 } as const;
const LINE_REACH = { fine: 14, coarse: 28 } as const;

const pointsOf = (points: readonly PlanLayerPoint[], width: number, height: number) =>
  points.map((point) => `${point.x * width},${point.y * height}`).join(" ");
/** Every disc of radius `r` in one path (two arcs each), so hundreds of marks are one element. */
const discsPath = (marks: AlreadyTakenPage["marks"], width: number, height: number, r: number) =>
  marks.map(({ x, y }) => `M${x * width - r} ${y * height}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`).join("");
const ticksPath = (marks: AlreadyTakenPage["marks"], width: number, height: number) =>
  marks.map(({ x, y }) => `M${x * width - 2.6} ${y * height}l1.8 1.9l3.4 -3.8`).join("");

/** The mark nearest a point of the sheet (pixels) within `reach`, or null. */
function markAt(marks: AlreadyTakenPage["marks"], at: { x: number; y: number }, width: number, height: number, reach: number) {
  let found: AlreadyTakenPage["marks"][number] | null = null;
  let best = reach;
  for (const mark of marks) {
    const distance = Math.hypot(mark.x * width - at.x, mark.y * height - at.y);
    if (distance <= best) { best = distance; found = mark; }
  }
  return found;
}

/** A grey element under the member's hand: which one, where (normalised), and whether a press pinned it. */
type Pointed = { key: string; itemIds: readonly string[]; at: { x: number; y: number }; pinned: boolean; place: string;
  /** A mark the poste shown holds without having retained it. */
  contested: boolean };

export function AlreadyTakenLayer({ frame, itemId, onOpenItem }: {
  frame: ItemDetailPageFrame;
  /** The poste shown: its own elements are never drawn in grey. */
  itemId: string;
  /** Opens another poste on this sheet. */
  onOpenItem?: (itemId: string) => void;
}) {
  const { on } = useAlreadyTaken();
  const layers = usePlanLayers();
  const marksScope = useCountMarks();
  const search = useCountSymbolSearch();
  const hand = useHandMeasures();
  const inert = anotherPlanToolActive(marksScope, search, hand);
  const data = layers?.data ?? null;
  const prefs = layers?.prefs;
  const hiddenSet = layers?.hiddenSet;
  // « Calques du plan » draws other postes in colour when the member asks it: those are not drawn twice.
  const shown = useMemo(() => {
    if (!data) return null;
    const coloured = (id: string) => Boolean(prefs?.showOtherPostes && !hiddenSet?.has(id));
    return alreadyTakenOnPage(data, itemId, coloured);
  }, [data, hiddenSet, itemId, prefs?.showOtherPostes]);
  const width = frame.size.width * frame.scale;
  const height = frame.size.height * frame.scale;
  const fingers = coarse();
  const reach = fingers ? REACH.coarse : REACH.fine;
  const lineReach = fingers ? LINE_REACH.coarse : LINE_REACH.fine;
  const visible = on && shown !== null && shown.page === frame.page && width > 0 && height > 0;
  const place = `${frame.page}:${itemId}:${data?.planContentSha256 ?? ""}`;

  const [pointed, setPointed] = useState<Pointed | null>(null);
  const current = pointed && pointed.place === place && visible && !inert ? pointed : null;
  const layer = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const down = useRef<{ x: number; y: number; slop: number } | null>(null);

  /** The grey element under a point of the screen: a mark within reach, else a tracé whose line takes the event. */
  const hit = useCallback((event: { clientX: number; clientY: number; target: EventTarget | null }, pinned: boolean): Pointed | null => {
    const bounds = layer.current?.getBoundingClientRect();
    if (!shown || !bounds) return null;
    const at = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
    const at01 = { x: at.x / width, y: at.y / height };
    const mark = markAt(shown.marks, at, width, height, reach);
    if (mark) return { key: `m:${mark.key}`, itemIds: mark.itemIds, at: at01, pinned, place, contested: mark.contested };
    const traceKey = event.target instanceof Element ? event.target.getAttribute("data-deja-pris-trace") : null;
    const trace = traceKey ? shown.traces.find((entry) => entry.key === traceKey) : undefined;
    return trace ? { key: `t:${trace.key}`, itemIds: trace.itemIds, at: at01, pinned, place, contested: false } : null;
  }, [height, place, reach, shown, width]);

  const press = {
    onPointerDown: (event: ReactPointerEvent) => {
      down.current = { x: event.clientX, y: event.clientY, slop: PLAN_POINTER_SLOP[event.pointerType === "pen" ? "pen" : event.pointerType === "touch" ? "touch" : "mouse"] };
    },
    onClick: (event: ReactMouseEvent) => {
      const start = down.current;
      down.current = null;
      // A press that slid moved the plan: it is the plan's.
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= start.slop) return;
      const found = hit(event, true);
      if (!found) return;
      event.stopPropagation();
      setPointed((value) => (value?.pinned && value.key === found.key && value.place === found.place ? null : found));
    },
    onPointerMove: (event: ReactPointerEvent) => {
      if (event.pointerType !== "mouse" || event.buttons !== 0) return;
      const found = hit(event, false);
      setPointed((value) => {
        if (value?.pinned) return value;
        if (!found) return value ? null : value;
        return value?.key === found.key && value.place === found.place ? value : found;
      });
    },
    onPointerLeave: () => setPointed((value) => (value?.pinned ? value : null)),
  };

  // A pinned card closes on a press anywhere else, and with Escape from inside it.
  const pinned = current?.pinned ?? false;
  useEffect(() => {
    if (!pinned) return;
    const away = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && (card.current?.contains(target) || layer.current?.contains(target))) return;
      setPointed(null);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [pinned]);
  // A pinned card takes the keyboard (its « Ouvrir le poste » first); closing it gives the keyboard back to the plan.
  const pinnedKey = pinned ? current?.key ?? null : null;
  useEffect(() => {
    if (pinnedKey) card.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [pinnedKey]);
  const close = () => {
    const back = card.current?.contains(document.activeElement) ? layer.current?.closest<HTMLElement>("[role=region]") : null;
    setPointed(null);
    back?.focus({ preventScroll: true });
  };
  const onCardKey = (event: ReactKeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    close();
  };

  // The drawing depends on what the page holds and on the scale only: hovering one element redraws none.
  const drawing = useMemo(() => {
    if (!shown) return null;
    return (
      <>
        {shown.traces.map((trace) => (trace.kind === "surface" ? (
          <polygon key={trace.key} points={pointsOf(trace.points, width, height)} fill={GREY} fillOpacity={0.08} stroke={GREY}
            strokeOpacity={0.6} strokeWidth={2} strokeDasharray="6 4" strokeLinejoin="round" pointerEvents="none" />
        ) : (
          <g key={trace.key} pointerEvents="none">
            <polyline points={pointsOf(trace.points, width, height)} fill="none" stroke={HALO} strokeWidth={6} strokeOpacity={0.7}
              strokeLinecap="round" strokeLinejoin="round" />
            <polyline points={pointsOf(trace.points, width, height)} fill="none" stroke={GREY} strokeWidth={3} strokeOpacity={0.6}
              strokeLinecap="round" strokeLinejoin="round" />
          </g>
        )))}
        {shown.marks.length ? <>
          <path d={discsPath(shown.marks, width, height, DISC)} fill={GREY} fillOpacity={0.6} stroke={HALO} strokeWidth={1.5} pointerEvents="none" />
          <path d={ticksPath(shown.marks, width, height)} fill="none" stroke={HALO} strokeWidth={1.4} strokeLinecap="round"
            strokeLinejoin="round" pointerEvents="none" />
          {/* Around the poste shown's own proposal that another poste retained: a dashed grey ring, wider than its sign. */}
          {shown.marks.some((mark) => mark.contested) ? <path data-testid="deja-pris-conteste"
            d={discsPath(shown.marks.filter((mark) => mark.contested), width, height, CONTESTED)} fill="none" stroke={GREY}
            strokeWidth={2.5} strokeDasharray="3 2" pointerEvents="none" /> : null}
        </> : null}
      </>
    );
  }, [height, shown, width]);
  // Where a press reaches a grey element: around each mark, along each tracé's line (never a surface's inside, which
  // may cover a room and what is in it).
  const targets = useMemo(() => {
    if (!shown) return null;
    return (
      <>
        {shown.traces.map((trace) => {
          const common = { "data-deja-pris-trace": trace.key, fill: "none", stroke: "transparent", strokeWidth: lineReach,
            strokeLinejoin: "round" as const, pointerEvents: "stroke" as const, className: "cursor-pointer" };
          return trace.kind === "surface"
            ? <polygon key={trace.key} {...common} points={pointsOf(trace.points, width, height)} />
            : <polyline key={trace.key} {...common} strokeLinecap="round" points={pointsOf(trace.points, width, height)} />;
        })}
        {shown.marks.length ? <path d={discsPath(shown.marks, width, height, reach)} fill="transparent" pointerEvents="all"
          className="cursor-pointer" /> : null}
      </>
    );
  }, [height, lineReach, reach, shown, width]);

  if (!visible || !shown) return null;
  const postes = current ? current.itemIds.flatMap((id) => shown.postes.get(id) ?? []) : [];
  return (
    <div ref={layer} className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="deja-pris"
      data-inert={inert ? "" : undefined}>
      <svg className="absolute inset-0 overflow-visible" width={width} height={height} role="img" aria-label={alreadyTakenSummary(shown)}>
        {drawing}
        {/* Marked as not the plan: a tap here is the layer's, never the plan's own (« Symboles identiques »'s quiet search). */}
        {inert ? null : <g data-plan-tap-ignore="" {...press}>{targets}</g>}
      </svg>
      {shown.incomplete ? <p className="absolute left-2 top-2 rounded-control border border-border bg-surface px-2 py-1 text-xs text-muted-foreground">
        {`${WORDS.tool} : ${WORDS.incomplete}`}</p> : null}
      {current && postes.length ? (
        <div ref={card} role="group" aria-label={WORDS.element} data-testid="deja-pris-carte" onKeyDown={onCardKey}
          className={`${current.pinned ? "pointer-events-auto" : "pointer-events-none"} absolute z-10 flex max-w-80 -translate-x-1/2 translate-y-3 flex-col gap-1 rounded-control border border-border bg-surface p-2 text-xs shadow-md`}
          style={{ left: current.at.x * width, top: current.at.y * height }}>
          {postes.map((poste) => (
            <div key={poste.itemId} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1">{alreadyTakenSaying(poste)}</span>
              {current.pinned && onOpenItem && poste.label !== null ? <Button size="xs" variant="outline" className="pointer-coarse:h-11"
                aria-label={`${WORDS.open} « ${poste.label} »`} onClick={() => { setPointed(null); onOpenItem(poste.itemId); }}>{WORDS.open}</Button> : null}
            </div>
          ))}
          {current.contested ? <strong className="font-medium">{WORDS.contested}</strong> : null}
          {current.pinned ? <Button size="xs" variant="ghost" className="self-end pointer-coarse:h-11" onClick={close}>
            {WORDS.close}</Button> : null}
        </div>
      ) : null}
    </div>
  );
}
