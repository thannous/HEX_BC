"use client";

import { CheckCheck } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent } from "react";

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
 * marks and tracés, in one neutral grey, laid above the highlight's veil and under the poste's own elements (which keep
 * their look). The sheet's layers (PlanLayersScope) read the page once, and again after a mark's or a tracé's command.
 *
 * Drawn to be read at any zoom: each taken mark is a pastille of a constant size on screen (16 px, a 2 px halo of the
 * paper, a tick), each tracé a thick grey line cased in the paper's colour; with more contrast asked, the ink of the
 * text. Everything is one SVG: one path for every pastille, one for their ticks, one line per tracé; no state per element.
 *
 * Its presses are its own first: the layer hears the plan's presses as they come down (capture on the plan's frame),
 * whatever layer lies on top, so a tap, a pen's tap or a click within reach of a grey element (a finger's 22 px, a
 * mouse's 10, a line's half width) opens its card, « Validé pour » or « Déjà pris par » with « Ouvrir le poste », and
 * goes no further: « Symboles identiques »' quiet search, the plan's tap, nothing else sees it. A control laid over the
 * plan (a mark of the poste shown, a button) keeps its own press. A press that slid is the plan's: it pans. A mouse
 * hovering an element shows its card's words. While another tool of the plan takes the presses (a mark placed, a tracé,
 * a search), the grey stays drawn, so what is taken still shows while counting, but takes no press. The toggle (on by
 * default) is kept per device and member.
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

/** The grey and its casing, as classes: the theme's tokens (dark mode included), the text's ink when more contrast is asked. */
const INK = "fill-muted-foreground contrast-more:fill-foreground";
const LINE = "stroke-muted-foreground contrast-more:stroke-foreground";
const HALO = "var(--trace-halo)";
/** On screen, in CSS pixels whatever the zoom: a pastille's radius (16 px across, its halo outside). */
const PASTILLE = 8;
/** The ring around a mark of the poste shown that another poste took: outside its 16 px sign. */
const CONTESTED = 13;
/** How far a press reaches a mark (a finger's 44 px across), a tracé's line (its whole width). */
const REACH = { fine: 10, coarse: 22 } as const;
const LINE_REACH = { fine: 14, coarse: 28 } as const;
/** What lies over the plan and keeps its own press: a mark of the poste shown, a shape's outline, a button, a link, a field,
 * the card. */
const KEEPS_ITS_PRESS = "button, a[href], input, select, textarea, [role='button'], [role='dialog'], [data-mark], [data-shape]";

const pointsOf = (points: readonly PlanLayerPoint[], width: number, height: number) =>
  points.map((point) => `${point.x * width},${point.y * height}`).join(" ");
/** Every disc of radius `r` in one path (two arcs each), so hundreds of marks are one element. */
const discsPath = (marks: AlreadyTakenPage["marks"], width: number, height: number, r: number) =>
  marks.map(({ x, y }) => `M${x * width - r} ${y * height}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`).join("");
const ticksPath = (marks: AlreadyTakenPage["marks"], width: number, height: number) =>
  marks.map(({ x, y }) => `M${x * width - 3.5} ${y * height + 0.2}l2.4 2.5l4.6 -5`).join("");

type Pixel = { x: number; y: number };
const segmentDistance = (p: Pixel, a: Pixel, b: Pixel) => {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length)) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

/** A grey element under the member's hand: which one, where (normalised), and whether a press pinned it. */
type Pointed = { key: string; itemIds: readonly string[]; at: { x: number; y: number }; pinned: boolean; place: string;
  /** A mark the poste shown holds without having taken it. */
  contested: boolean };

/** The grey element at a point of the sheet (pixels): a mark within reach first, else a tracé whose line is within reach. */
function elementAt(shown: AlreadyTakenPage, at: Pixel, sheet: { width: number; height: number }, reach: number, lineReach: number) {
  let mark: AlreadyTakenPage["marks"][number] | null = null;
  let best = reach;
  for (const each of shown.marks) {
    const distance = Math.hypot(each.x * sheet.width - at.x, each.y * sheet.height - at.y);
    if (distance <= best) { best = distance; mark = each; }
  }
  if (mark) return { key: `m:${mark.key}`, itemIds: mark.itemIds, contested: mark.contested };
  for (const trace of shown.traces) {
    const pixels = trace.points.map((point) => ({ x: point.x * sheet.width, y: point.y * sheet.height }));
    const ring = trace.kind === "surface" ? [...pixels, pixels[0]] : pixels;
    for (let index = 1; index < ring.length; index += 1) {
      if (segmentDistance(at, ring[index - 1], ring[index]) <= lineReach / 2) {
        return { key: `t:${trace.key}`, itemIds: trace.itemIds, contested: false };
      }
    }
  }
  return null;
}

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
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const card = useRef<HTMLDivElement>(null);

  // What a press reads when it comes: the page's elements, the scale, whether the layer takes presses now.
  const latest = useRef({ shown, width, height, reach, lineReach, place, live: visible && !inert });
  useLayoutEffect(() => { latest.current = { shown, width, height, reach, lineReach, place, live: visible && !inert }; });
  const hitAt = useCallback((clientX: number, clientY: number): Omit<Pointed, "pinned"> | null => {
    const now = latest.current;
    if (!now.live || !now.shown || !root) return null;
    const bounds = root.getBoundingClientRect();
    const at = { x: clientX - bounds.left, y: clientY - bounds.top };
    const found = elementAt(now.shown, at, now, now.reach, now.lineReach);
    return found ? { ...found, at: { x: at.x / now.width, y: at.y / now.height }, place: now.place } : null;
  }, [root]);

  // The plan's frame hears every press before the layers over the page: the layer takes there what falls on its elements.
  const host = frame.overlay?.parentElement ?? root?.parentElement ?? null;
  useEffect(() => {
    if (!host) return;
    let down: { x: number; y: number; slop: number } | null = null;
    const keepsItsPress = (target: EventTarget | null) => target instanceof Element && target.closest(KEEPS_ITS_PRESS) !== null;
    const onDown = (event: PointerEvent) => {
      down = { x: event.clientX, y: event.clientY,
        slop: PLAN_POINTER_SLOP[event.pointerType === "pen" ? "pen" : event.pointerType === "touch" ? "touch" : "mouse"] };
    };
    const onClick = (event: MouseEvent) => {
      const start = down;
      down = null;
      // A press that slid moved the plan: it is the plan's.
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= start.slop) return;
      if (keepsItsPress(event.target)) return;
      const found = hitAt(event.clientX, event.clientY);
      if (!found) return;
      event.stopPropagation();
      event.preventDefault();
      setPointed((value) => (value?.pinned && value.key === found.key && value.place === found.place ? null : { ...found, pinned: true }));
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.buttons !== 0) return;
      const found = keepsItsPress(event.target) ? null : hitAt(event.clientX, event.clientY);
      setPointed((value) => {
        if (value?.pinned) return value;
        if (!found) return value ? null : value;
        return value?.key === found.key && value.place === found.place ? value : { ...found, pinned: false };
      });
    };
    const onLeave = () => setPointed((value) => (value?.pinned ? value : null));
    host.addEventListener("pointerdown", onDown, true);
    host.addEventListener("click", onClick, true);
    host.addEventListener("pointermove", onMove, { passive: true });
    host.addEventListener("pointerleave", onLeave);
    return () => {
      host.removeEventListener("pointerdown", onDown, true);
      host.removeEventListener("click", onClick, true);
      host.removeEventListener("pointermove", onMove);
      host.removeEventListener("pointerleave", onLeave);
    };
  }, [hitAt, host]);

  // A pinned card closes on a press anywhere else (not on it, not on a grey element), and with Escape from inside it.
  const pinned = current?.pinned ?? false;
  useEffect(() => {
    if (!pinned) return;
    const away = (event: PointerEvent) => {
      const target = event.target instanceof Node ? event.target : null;
      if (target && card.current?.contains(target)) return;
      if (hitAt(event.clientX, event.clientY)) return;
      setPointed(null);
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [hitAt, pinned]);
  // A pinned card takes the keyboard (its « Ouvrir le poste » first); closing it gives the keyboard back to the plan.
  const pinnedKey = pinned ? current?.key ?? null : null;
  useEffect(() => {
    if (pinnedKey) card.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
  }, [pinnedKey]);
  const close = () => {
    const back = card.current?.contains(document.activeElement) ? root?.closest<HTMLElement>("[role=region]") : null;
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
    const contested = shown.marks.filter((mark) => mark.contested);
    return (
      <>
        {shown.traces.map((trace) => {
          const points = pointsOf(trace.points, width, height);
          const Shape = trace.kind === "surface" ? "polygon" : "polyline";
          return (
            <g key={trace.key} data-testid="deja-pris-trace">
              {trace.kind === "surface" ? <polygon points={points} className={INK} fillOpacity={0.1} stroke="none" /> : null}
              <Shape points={points} fill="none" stroke={HALO} strokeWidth={8} strokeLinecap="round" strokeLinejoin="round" />
              <Shape points={points} fill="none" className={LINE} strokeWidth={4} strokeLinecap="round" strokeLinejoin="round"
                strokeDasharray={trace.kind === "surface" ? "10 5" : undefined} />
            </g>
          );
        })}
        {shown.marks.length ? <>
          <path data-testid="deja-pris-pastilles" d={discsPath(shown.marks, width, height, PASTILLE)} className={INK} stroke={HALO}
            strokeWidth={2} paintOrder="stroke" />
          <path d={ticksPath(shown.marks, width, height)} fill="none" stroke={HALO} strokeWidth={2} strokeLinecap="round"
            strokeLinejoin="round" />
          {/* Around the poste shown's own proposal that another poste took: a dashed grey ring, wider than its sign. */}
          {contested.length ? <path data-testid="deja-pris-conteste" d={discsPath(contested, width, height, CONTESTED)} fill="none"
            className={LINE} strokeWidth={2.5} strokeDasharray="3 2" /> : null}
        </> : null}
      </>
    );
  }, [height, shown, width]);

  if (!visible || !shown) return null;
  const postes = current ? current.itemIds.flatMap((id) => shown.postes.get(id) ?? []) : [];
  return (
    <div ref={setRoot} className="pointer-events-none absolute left-0 top-0" style={{ width, height }} data-testid="deja-pris"
      data-inert={inert ? "" : undefined}>
      <svg className="pointer-events-none absolute inset-0 overflow-visible" width={width} height={height} role="img"
        aria-label={alreadyTakenSummary(shown)}>
        {drawing}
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
