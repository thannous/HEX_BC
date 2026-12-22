"use client";

import { createContext, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useCountSymbolReviewQueue } from "@/components/takeoff/count-marks/CountSymbolReviewQueue";
import { COUNT_MARKS_EDIT_LIMIT } from "@/lib/takeoff/count-marks-contracts";
import { inCountRegion } from "@/lib/takeoff/count-marks-view";
import {
  isOpenCountMark,
  nextOpenReviewZone,
  offersReviewZones,
  reviewZoneLeft,
  reviewZones,
  type ReviewZone,
} from "@/lib/takeoff/count-marks-zones";
import { PLAN_BRING } from "@/lib/takeoff/plan-bring";

import { useCountMarks } from "./countMarksContext";

/**
 * The review of a sheet's proposed marks zone by zone (count-marks-zones.ts), shared by the marks' window (the sheet's map
 * and the gestures, CountZoneReview) and the plan (the zone shown, CountZoneLayer). It holds only which zone is shown and
 * the last gestures on a zone, to undo them: the marks, the session and its save stay the marks' own (CountMarksScope).
 */

/** A zone kept or dismissed: what undoing it takes back, every gesture made on its marks from then on. */
type ZoneGesture = { zone: number; kind: "kept" | "dismissed"; markIds: readonly string[]; before: ReadonlySet<string> };

export type CountZoneReviewValue = {
  zones: readonly ReviewZone[];
  zone: ReviewZone;
  /** What « Garder » and « Écarter » take now: the zone's marks, up to what one save still holds. */
  keeps: readonly string[];
  dismisses: readonly string[];
  /** Whether the session holds all one save takes: it is saved before the review goes on. */
  full: boolean;
  /** How many marks of the sheet still wait. */
  left: number;
  /** The next zone with a mark waiting, or null. */
  next: number | null;
  /** The last zone kept or dismissed, while its gestures are not saved. */
  last: { name: string; kind: ZoneGesture["kind"]; count: number } | null;
  /** Whether no gesture can be made now: a save or a read under way, marks of the sheet still to read, a question asked. */
  held: boolean;
  go: (index: number) => void;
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

/** The review under way, or null. */
export const useCountZoneReview = () => useContext(ZoneReview);
/** Starts the review by zones, or null while it is not offered (few marks waiting, one zone, no right to edit). */
export const useStartCountZoneReview = () => useContext(ZoneReviewStart);

export function CountZoneReviewProvider({ children }: { children: ReactNode }) {
  const marks = useCountMarks();
  const guided = Boolean(useCountSymbolReviewQueue()?.queue?.length);
  // The zone belongs to the sheet it was opened on: another answer or page leaves the review.
  const sheet = marks?.answer ? `${marks.answer.answerId}:${marks.page}` : null;
  const [opened, setOpened] = useState<{ sheet: string; index: number; done: readonly ZoneGesture[] } | null>(null);
  const available = Boolean(marks?.status === "ready" && marks.canEdit && marks.planFrame && !marks.pointingBlocked && marks.pageSize) && !guided;
  const current = available && opened?.sheet === sheet ? opened : null;
  const reviewing = current !== null;
  const shown = marks?.shown;
  const size = marks?.pageSize ?? null;
  const zones = useMemo(() => (reviewing && shown && size ? reviewZones(shown, size) : null), [reviewing, shown, size]);
  const offered = useMemo(() => Boolean(available && !reviewing && shown && offersReviewZones(shown, size)), [available, reviewing, shown, size]);

  const bring = (zone: Pick<ReviewZone, "box">) => {
    const frame = marks?.planFrame;
    if (frame?.bring) frame.bring(zone.box, { share: PLAN_BRING.zoneShare });
    else frame?.centre({ x: (zone.box.x0 + zone.box.x1) / 2, y: (zone.box.y0 + zone.box.y1) / 2 });
  };
  const start = () => {
    if (!marks || !sheet || !size) return;
    const all = reviewZones(marks.shown, size);
    const first = nextOpenReviewZone(all, -1) ?? 0;
    marks.panel.set(true);
    marks.select(null);
    setOpened({ sheet, index: first, done: [] });
    bring(all[first]!);
  };

  // Every mark of the sheet is read before a zone is judged: a zone kept with some of its marks unread would look done.
  const nextAfter = marks?.loaded?.nextAfter ?? null;
  const loadMore = useEffectEvent(() => marks?.loadMore());
  useEffect(() => {
    if (reviewing && nextAfter) loadMore();
  }, [nextAfter, reviewing]);

  const zone = zones && current ? zones[Math.min(current.index, zones.length - 1)]! : null;
  const entries = marks?.draft?.entries;
  /** What undoing a zone's gesture takes out of the session now: the gestures made on its marks since. */
  const undoneBy = (gesture: ZoneGesture) => (entries ?? []).filter((entry) => entry.markId && gesture.markIds.includes(entry.markId)
    && !gesture.before.has(entry.id));
  const lastDone = current?.done.findLast((gesture) => undoneBy(gesture).length > 0) ?? null;

  // A mark looked at alone and decided gives its place to the next one of the zone.
  const activeId = marks?.activeId ?? null;
  const active = activeId ? shown?.find(({ markId }) => markId === activeId) : undefined;
  const lookedAt = useRef<string | null>(null);
  const advance = useEffectEvent((decided: string) => {
    if (zone && activeId === decided) select(zone.look[0] ?? null);
  });
  const waiting = Boolean(active && isOpenCountMark(active));
  useEffect(() => {
    const before = lookedAt.current;
    lookedAt.current = reviewing && waiting ? activeId : null;
    if (reviewing && before && before === activeId && !waiting) advance(before);
  }, [activeId, reviewing, waiting]);

  function select(markId: string | null) {
    if (!marks) return;
    const mark = marks.shown.find((candidate) => candidate.markId === markId);
    const region = marks.planFrame?.visible();
    // The zone stays laid as it is: a mark already in sight moves nothing.
    marks.select(markId, { centre: Boolean(mark && !(region && inCountRegion(mark, region))) });
  }

  let value: CountZoneReviewValue | null = null;
  if (marks && current && zones && zone) {
    const held = marks.saving || marks.reloading || Boolean(nextAfter) || marks.question !== null || marks.dialog !== null
      || marks.refusedQuestion !== null || marks.mode.kind !== "idle";
    const next = nextOpenReviewZone(zones, zone.index);
    const room = Math.max(0, COUNT_MARKS_EDIT_LIMIT - (entries?.length ?? 0));
    const keeps = zone.clear.slice(0, room), dismisses = zone.dismissed.slice(0, room);
    const go = (index: number, done = current.done) => {
      const target = zones[index];
      if (!target) return;
      setOpened({ ...current, index, done });
      marks.select(null);
      bring(target);
    };
    /** A gesture on the zone's marks, then those it leaves to look at alone, else the next zone that waits. */
    const decide = (kind: ZoneGesture["kind"], markIds: readonly string[], made: () => boolean) => {
      const before = new Set((entries ?? []).map(({ id }) => id));
      if (held || !markIds.length || !made()) return;
      const done = [...current.done, { zone: zone.index, kind, markIds, before }];
      const left = [...zone.clear, ...zone.look].filter((markId) => !markIds.includes(markId));
      if (!left.length && next !== null) {
        go(next, done);
        return;
      }
      setOpened({ ...current, done });
      select(left.find((markId) => zone.look.includes(markId)) ?? null);
    };
    const keep = () => decide("kept", keeps, () => marks.retainMarks(keeps));
    const dismiss = () => decide("dismissed", dismisses, () => marks.removeMarks(dismisses, "not_this_item"));
    const undo = () => {
      if (held || !lastDone || !marks.withoutEntries(undoneBy(lastDone).map(({ id }) => id))) return;
      go(lastDone.zone, current.done.slice(0, current.done.indexOf(lastDone)));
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
          if (event.key.toLowerCase() !== "z" || !lastDone) return false;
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
          case "g": if (!event.repeat) keep(); return true;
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
      zones, zone, keeps, dismisses, full: room === 0, next, held, keep, dismiss, undo, look, stop, onKey, go: (index) => go(index),
      left: zones.reduce((sum, each) => sum + reviewZoneLeft(each), 0),
      last: lastDone && { name: zones[lastDone.zone]!.name, kind: lastDone.kind, count: lastDone.markIds.length },
    };
  }
  return (
    <ZoneReviewStart.Provider value={offered ? start : null}>
      <ZoneReview.Provider value={value}>{children}</ZoneReview.Provider>
    </ZoneReviewStart.Provider>
  );
}
