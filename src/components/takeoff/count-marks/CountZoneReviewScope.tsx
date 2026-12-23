"use client";

import { createContext, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useCountSymbolReviewQueue } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { useWorkspaceWindowTab } from "@/components/workspace";
import { COUNT_MARKS_EDIT_LIMIT } from "@/lib/takeoff/count-marks-contracts";
import { inCountRegion, retainedNeighbours, type CountMarkDraftEntry } from "@/lib/takeoff/count-marks-view";
import {
  isOpenCountMark,
  nextOpenReviewZone,
  offersReviewZones,
  reviewZoneAt,
  reviewZoneGrid,
  reviewZoneLeft,
  reviewZones,
  type ReviewZone,
} from "@/lib/takeoff/count-marks-zones";

import { COUNT_MARKS_PANEL_ID, useCountMarks, type CountMarksGestures } from "./countMarksContext";

/**
 * The review of a sheet's proposed marks zone by zone (count-marks-zones.ts), shared by the marks' window (the sheet's map
 * and the gestures, CountZoneReview) and the plan (the zone shown, CountZoneLayer). It holds only which zone is shown and
 * which gestures were made together, to undo them so: the marks, the session and its save stay the marks' own
 * (CountMarksScope).
 */

/** A zone kept or dismissed: the gestures of the session undone together. */
type ZoneGesture = { zone: number; ids: readonly string[] };

type Opened = {
  sheet: string;
  index: number;
  /** Moves on each time a zone is asked for, the one shown included: the plan brings it. */
  asked: number;
  /** The gestures the session already held: the review undoes only its own. */
  before: ReadonlySet<string>;
  done: readonly ZoneGesture[];
  /** The zones that had a mark waiting at some time of the review: once none waits, they are reviewed. */
  waited: ReadonlySet<number>;
};

/**
 * How long a zone just reached by a gesture takes none: the second press of a double click, or a key pressed twice, was
 * meant for the zone before it.
 */
export const ZONE_SETTLE_MS = 400;

export type CountZoneReviewValue = {
  zones: readonly ReviewZone[];
  zone: ReviewZone;
  asked: number;
  /** Whether each zone was reviewed: a mark waited there, none does now. */
  reviewed: (zone: ReviewZone) => boolean;
  /** What « Garder » and « Écarter » take now: the zone's marks, up to what one save still holds. */
  keeps: readonly string[];
  dismisses: readonly string[];
  /** Whether the session holds all one save takes: it is saved before the review goes on. */
  full: boolean;
  /** How many marks of the sheet still wait. */
  left: number;
  /** The next zone with a mark waiting, or null. */
  next: number | null;
  /** What « Annuler » takes back: the last zone kept or dismissed, or the last gesture on one mark; null once saved. */
  last: { zone: string | null; kind: "kept" | "dismissed" | null; count: number } | null;
  /** Whether no gesture can be made now: a save or a read under way, marks of the sheet still to read, a question asked. */
  held: boolean;
  /** Whether the zone was just reached by a gesture (ZONE_SETTLE_MS). */
  settling: boolean;
  /** Reads again what could not be read, the sheet's marks or the rest of them; null when nothing failed. */
  readAgain: (() => void) | null;
  go: (index: number) => void;
  /** « Zone suivante »: the next zone that waits. */
  goNext: () => void;
  keep: () => void;
  dismiss: () => void;
  undo: () => void;
  /** Selects the next (or previous) mark of the zone to look at alone. */
  look: (step?: 1 | -1) => void;
  stop: () => void;
  /** A key of the review, from its window or the plan; whether it took it. */
  onKey: (event: KeyboardEvent<HTMLElement>) => boolean;
};

const ZoneReview = createContext<CountZoneReviewValue | null>(null);
const ZoneReviewStart = createContext<(() => void) | null>(null);

/**
 * The review under way, or null. It waits while the marks' window is closed or behind another tab: its veil and its keys
 * never stay on the plan without the gestures they belong to. Reopened, the window shows the zone where it was left.
 */
export function useCountZoneReview() {
  const review = useContext(ZoneReview);
  const open = useCountMarks()?.panel.open;
  const tab = useWorkspaceWindowTab(COUNT_MARKS_PANEL_ID);
  return open && (tab?.shown ?? true) ? review : null;
}
/** Starts the review by zones, or null while it is not offered (few marks waiting, one zone, no right to edit). */
export const useStartCountZoneReview = () => useContext(ZoneReviewStart);

/** What the undo of a gesture on one mark says: kept, dismissed, or neither (added, moved, given to another item…). */
const kindOf = ({ gesture }: CountMarkDraftEntry) => gesture.op === "retain" ? "kept" : gesture.op === "remove" ? "dismissed" : null;

export function CountZoneReviewProvider({ children }: { children: ReactNode }) {
  const marks = useCountMarks();
  const guided = Boolean(useCountSymbolReviewQueue()?.queue?.length);
  // The zone belongs to the sheet it was opened on: another answer or page leaves the review, for good.
  const sheet = marks?.answer ? `${marks.answer.answerId}:${marks.page}` : null;
  const [opened, setOpened] = useState<Opened | null>(null);
  if (opened && sheet && opened.sheet !== sheet) setOpened(null);
  const available = Boolean(marks?.status === "ready" && marks.canEdit && marks.planFrame && !marks.pointingBlocked && marks.pageSize) && !guided;
  const current = available && opened?.sheet === sheet ? opened : null;
  const reviewing = current !== null;
  const shown = marks?.shown;
  const size = marks?.pageSize ?? null;
  const zones = useMemo(() => (reviewing && shown && size ? reviewZones(shown, size) : null), [reviewing, shown, size]);
  const offered = useMemo(() => Boolean(available && !reviewing && shown && offersReviewZones(shown, size)), [available, reviewing, shown, size]);
  const waiting = zones?.filter((each) => reviewZoneLeft(each) && !current?.waited.has(each.index)) ?? [];
  if (current && waiting.length) setOpened({ ...current, waited: new Set([...current.waited, ...waiting.map(({ index }) => index)]) });

  const start = () => {
    if (!marks || !sheet || !size) return;
    marks.panel.set(true);
    marks.select(null);
    setOpened({ sheet, index: nextOpenReviewZone(reviewZones(marks.shown, size), -1) ?? 0, asked: 0,
      before: new Set(marks.draft?.entries.map(({ id }) => id)), done: [], waited: new Set() });
  };

  // Reached by a link to the marks (« Vérifier », of a sheet counted), the first sheet read opens on its review, once: however
  // few wait, or none, while the page itself is still to be declared verified.
  const linked = useRef(false);
  useEffect(() => { linked.current = window.location.hash === `#${COUNT_MARKS_PANEL_ID}`; }, []);
  const arrive = useEffectEvent(() => {
    const state = marks?.summary?.pages.find(({ page }) => page === marks.page)?.state;
    if (linked.current && shown?.length && state !== "verified") start();
    linked.current = false;
  });
  const read = available && Boolean(shown && size);
  useEffect(() => { if (read) arrive(); }, [read]);

  // The zone just reached by a gesture, while it takes none.
  const [settlingAt, setSettlingAt] = useState<number | null>(null);
  useEffect(() => {
    if (settlingAt === null) return;
    const timer = window.setTimeout(() => setSettlingAt(null), ZONE_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [settlingAt]);

  // Every mark of the sheet is read before a zone is judged: a zone kept with some of its marks unread would look done.
  const nextAfter = marks?.loaded?.nextAfter ?? null;
  const loadMore = useEffectEvent(() => marks?.loadMore());
  useEffect(() => {
    if (reviewing && nextAfter) loadMore();
  }, [nextAfter, reviewing]);

  const zone = zones && current ? zones[Math.min(current.index, zones.length - 1)]! : null;
  const entries = marks?.draft?.entries;
  const full = (entries?.length ?? 0) >= COUNT_MARKS_EDIT_LIMIT;

  // A mark looked at alone and decided gives its place to the next one of the zone, while a gesture can still be made.
  const activeId = marks?.activeId ?? null;
  const active = activeId ? shown?.find(({ markId }) => markId === activeId) : undefined;
  const lookedAt = useRef<string | null>(null);
  const advance = useEffectEvent((decided: string) => {
    if (zone && activeId === decided) select(full ? null : zone.look[0] ?? null);
  });
  const undecided = Boolean(active && isOpenCountMark(active));
  useEffect(() => {
    const before = lookedAt.current;
    lookedAt.current = reviewing && undecided ? activeId : null;
    if (reviewing && before && before === activeId && !undecided) advance(before);
  }, [activeId, reviewing, undecided]);

  function select(markId: string | null) {
    if (!marks) return;
    const mark = marks.shown.find((candidate) => candidate.markId === markId);
    const region = marks.planFrame?.clear();
    // The zone stays laid as it is: a mark already in sight, clear of the panels, moves nothing.
    marks.select(markId, { centre: Boolean(mark && !(region && inCountRegion(mark, region))) });
  }

  let value: CountZoneReviewValue | null = null;
  if (marks && current && zones && zone && size) {
    const unread = !marks.reloading && (marks.readFailed ? marks.retry : nextAfter ? marks.loadMore : null);
    const held = marks.saving || marks.reloading || marks.readFailed || Boolean(nextAfter) || marks.question !== null || marks.dialog !== null
      || marks.refusedQuestion !== null || marks.mode.kind !== "idle";
    const settling = settlingAt !== null;
    const next = nextOpenReviewZone(zones, zone.index);
    const room = Math.max(0, COUNT_MARKS_EDIT_LIMIT - (entries?.length ?? 0));
    const keeps = zone.clear.slice(0, room), dismisses = zone.dismissed.slice(0, room);
    const go = (index: number, done = current.done, settle = false) => {
      if (!zones[index]) return;
      const asked = current.asked + 1;
      setOpened({ ...current, index, done, asked });
      setSettlingAt(settle ? asked : null);
      marks.select(null);
    };
    const goNext = (done = current.done) => {
      if (next !== null) go(next, done, true);
    };
    /** A gesture on the zone's marks, then those it leaves to look at alone, else the next zone that waits. */
    const decide = (markIds: readonly string[], made: () => CountMarksGestures) => {
      if (held || settling || !markIds.length) return;
      const ids = made();
      if (!ids) return;
      const done = [...current.done, { zone: zone.index, ids }];
      const left = [...zone.clear, ...zone.look].filter((markId) => !markIds.includes(markId));
      if (!left.length && next !== null) {
        goNext(done);
        return;
      }
      setOpened({ ...current, done });
      select(markIds.length < room ? left.find((markId) => zone.look.includes(markId)) ?? null : null);
    };
    const keep = () => decide(keeps, () => marks.retainMarks(keeps));
    // A proposal standing where a mark is kept is its double: the reason says it, for who reads the history.
    const dismiss = () => decide(dismisses, () => marks.removeLegendMarks(dismisses, { reason: "not_this_item", note: null,
      duplicates: new Set(dismisses.filter((markId) => {
        const mark = marks.shown.find((candidate) => candidate.markId === markId);
        return mark && retainedNeighbours(marks.shown, mark, size, markId).length > 0;
      })) }));

    // The last gesture made during the review and not saved yet; with it, those of the zone it was made with.
    const lastEntry = entries?.findLast((entry) => !current.before.has(entry.id) && entry.page === marks.page);
    const lastDone = lastEntry && current.done.findLast(({ ids }) => ids.includes(lastEntry.id));
    const undone = lastDone ? entries!.filter(({ id }) => lastDone.ids.includes(id)).map(({ id }) => id) : lastEntry ? [lastEntry.id] : [];
    const lastMark = lastEntry?.markId ? marks.shown.find(({ markId }) => markId === lastEntry.markId) : undefined;
    const lastZone = lastDone ? lastDone.zone : lastMark ? reviewZoneAt(lastMark, reviewZoneGrid(size)) : null;
    const undo = () => {
      if (held || !undone.length || !marks.withoutEntries(undone)) return;
      go(lastZone ?? zone.index, current.done.filter((gesture) => gesture !== lastDone));
      // A mark decided alone is looked at again.
      if (!lastDone && lastMark) select(lastMark.markId);
    };
    const look = (step: 1 | -1 = 1) => {
      const at = activeId ? zone.look.indexOf(activeId) : -1;
      const index = at < 0 ? (step > 0 ? 0 : zone.look.length - 1) : (at + step + zone.look.length) % zone.look.length;
      if (zone.look.length) select(zone.look[index]!);
    };
    const stop = () => {
      setOpened(null);
      marks.planFrame?.bring?.({ x0: 0, y0: 0, x1: 1, y1: 1 }, { share: 1 });
    };
    const onKey = (event: KeyboardEvent<HTMLElement>) => {
      // A mark being placed or moved keeps the keys of the plan.
      if (event.defaultPrevented || event.nativeEvent.isComposing || marks.mode.kind !== "idle") return false;
      const act = () => {
        const command = event.ctrlKey || event.metaKey;
        if (event.altKey || event.shiftKey) return false;
        if (command) {
          if (event.key.toLowerCase() !== "z" || !undone.length) return false;
          if (!event.repeat) undo();
          return true;
        }
        switch (event.key) {
          case "ArrowLeft": go((zone.index + zones.length - 1) % zones.length); return true;
          case "ArrowRight": go((zone.index + 1) % zones.length); return true;
          case "ArrowUp": look(-1); return true;
          case "ArrowDown": look(1); return true;
          case "Escape": stop(); return true;
        }
        switch (event.key.toLowerCase()) {
          case "c": if (!event.repeat) keep(); return true;
          case "x": if (!event.repeat) dismiss(); return true;
          default: return false;
        }
      };
      if (!act()) return false;
      event.preventDefault();
      event.stopPropagation();
      return true;
    };
    value = {
      zones, zone, asked: current.asked, keeps, dismisses, full, next, held, settling, readAgain: unread || null, keep, dismiss, undo, look, stop, onKey,
      go: (index) => go(index), goNext: () => goNext(),
      reviewed: (each) => !reviewZoneLeft(each) && current.waited.has(each.index),
      left: zones.reduce((sum, each) => sum + reviewZoneLeft(each), 0),
      last: lastEntry ? { zone: lastZone === null ? null : zones[lastZone]!.name, kind: kindOf(lastEntry), count: undone.length } : null,
    };
  }
  return (
    <ZoneReviewStart.Provider value={offered ? start : null}>
      <ZoneReview.Provider value={value}>{children}</ZoneReview.Provider>
    </ZoneReviewStart.Provider>
  );
}
