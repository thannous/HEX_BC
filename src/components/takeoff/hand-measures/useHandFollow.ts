"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { uiFill, useUiLanguage } from "@/components/i18n/ui-copy";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnAxis } from "@/lib/takeoff/plan-traces/drawn-axis";
import type { DrawnPath } from "@/lib/takeoff/plan-traces/drawn-path";
import { runToTrace, walkIncomplete, type DrawnRun } from "@/lib/takeoff/plan-traces/drawn-run";
import { isDrawnAxis, type DrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { DRAWN_SELECTION_REFUSALS } from "@/lib/takeoff/plan-traces/drawn-selection-rules";
import { distanceToPlanTrace, toPagePoint, type PlanPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";

import { createFollowReader } from "./followReader";

/**
 * What « Suivre un trait du plan » has selected before it is taken, and how the member changes it, each with a visible
 * control (shortcuts second):
 *
 * - a tap on a printed stroke selects the run under it (the nearest of the runs there; « Trait suivant », or Tab, steps
 *   to the next); on a pipe drawn by its two faces, its axis, the face being the alternative (« Prendre le bord »);
 * - a second tap on the selection takes it; a tap further along the network selects the way between the two taps
 *   (« Autre chemin » steps through the other ways close to it); a tap on another network selects its run;
 * - « Tous les traits de ce style » selects every run drawn with the pen of the selected run, its count and total said
 *   before they are laid, each as a tracé of its own.
 *
 * Every polyline taken goes through runToTrace (normalised to the page). The member can always fall back on the plain
 * run (« Prendre le bord », « Trait suivant ») or on tracing by hand.
 *
 * A run, an axis or a way too detailed to be kept within the length budget (`unfit`, drawn-run.ts) is never selected:
 * what a tap would take first refuses with its sentence (DRAWN_SELECTION_REFUSALS.tooDetailed), another run or axis under
 * the tap that is unfit is not offered, and the runs of a pen left out are counted in a sentence.
 */

type RunSelection = { kind: "run"; anchor: PlanPagePoint; candidates: DrawnRun[]; index: number; axis: DrawnAxis | null; useAxis: boolean };
type PathSelection = { kind: "path"; anchor: PlanPagePoint; paths: DrawnPath[]; index: number; base: RunSelection };
type StyleSelection =
  | { kind: "style"; base: RunSelection; status: "reading" }
  | { kind: "style"; base: RunSelection; status: "ready"; runs: DrawnRun[]; kept?: Set<DrawnRun> };
export type FollowSelection = RunSelection | PathSelection | StyleSelection;

export type FollowShown = {
  kind: "run" | "axis" | "path" | "style";
  /** The polylines « Prendre » lays, normalised to the page. */
  polylines: PlanTracePoint[][];
  partialReview: boolean;
  exceptions: { points: PlanTracePoint[]; reason: string; included: boolean; toggle: () => void }[];
  /** Provenance and the corresponding strokes on the selected portion only. */
  joins: NonNullable<DrawnRun["joins"]>;
  inferred: PlanTracePoint[][];
  /** Runs under the first tap, when more than one: « Trait suivant » steps through them. */
  candidates: number;
  candidate: number;
  /** A two-face pipe: whether its axis is taken (its face being the alternative). */
  axis: { taken: boolean; widthPt: number } | null;
  /** Other ways between the two taps. */
  paths: number;
  path: number;
  reading: boolean;
  /** Where the first tap selected it, normalised to the page (« Postes compatibles » selects it again from there). */
  anchor: PlanTracePoint;
};

type Outcome = { kind: "selected" } | { kind: "take" } | { kind: "said"; sentence: string };

type Update = FollowSelection | null | ((value: FollowSelection | null) => FollowSelection | null);

/** Two polylines of a tracé alike within the rounding of a command (9 decimals), as the database would store them: a taken
 *  one is found in the selection, a tracé just added in the page read again. */
export const sameTrace = (left: readonly PlanTracePoint[], right: readonly PlanTracePoint[]) => left.length === right.length
  && left.every((point, index) => Math.abs(point.x - right[index]!.x) < 1e-9 && Math.abs(point.y - right[index]!.y) < 1e-9);

export function useHandFollow({ index, size, active, page }: {
  index: DrawnSelectionIndex | null; size: PlanPageSize | null; active: boolean; page: number;
}) {
  const reader = useMemo(() => active && index ? createFollowReader(index) : null, [active, index]);
  useLayoutEffect(() => () => reader?.dispose(), [reader, page]);
  useEffect(() => { reader?.prepare(); }, [reader, page]);
  const [search, setSearch] = useState<typeof reader>(null);
  if (search && search !== reader) setSearch(null);
  const searching = reader !== null && search === reader;
  const cancelSearch = useCallback(() => {
    reader?.cancel();
    setSearch(null);
  }, [reader]);

  // A selection belongs to its tool and to the strokes it was made on: kept with them, it is read through them, so a tap
  // made the instant the strokes arrive is never undone by a late clean-up (an effect would run after the tap).
  const [held, setHeld] = useState<{ index: DrawnSelectionIndex | null; selection: FollowSelection | null }>({ index: null, selection: null });
  if (held.index && (!active || held.index !== index)) setHeld({ index: null, selection: null });
  const selection = active && held.index === index ? held.selection : null;
  // The last tap of the tool on its page, normalised, whatever it found (a printed label, where no stroke is), noted before
  // the page's strokes are read or refused (a scan with a text layer, a page too dense): « Postes compatibles » reads there.
  const [tapped, setTapped] = useState<{ page: number; point: PlanTracePoint } | null>(null);
  if (!active && tapped) setTapped(null);
  const setSelection = useCallback((next: Update) => setHeld((current) => ({ index,
    selection: typeof next === "function" ? next(current.index === index ? current.selection : null) : next })), [index]);
  const reading = useRef<AbortController | null>(null);
  // A sentence with a count is said in the interface's language, read when it is said.
  const language = useUiLanguage().text;
  const languageRef = useRef(language);
  languageRef.current = language;
  /** The strokes the reading of a same style was asked on. */
  const readingOn = useRef<DrawnSelectionIndex | null>(null);
  /**
   * A selection the estimator makes (a tap, a path, the next run, the axis or the face, the next way): it ends a reading
   * of a same style under way, whose answer is then dropped rather than laid over the newer choice.
   */
  const choose = useCallback((next: Update) => {
    cancelSearch();
    reading.current?.abort();
    reading.current = null;
    setSelection(next);
  }, [cancelSearch, setSelection]);

  const clear = useCallback(() => {
    choose(null);
    setTapped(null);
  }, [choose]);
  // A reading of the same style stops with its tool or its strokes (its answer, late, would belong to neither).
  useEffect(() => {
    if (!active) reading.current?.abort();
  }, [active]);
  useEffect(() => () => {
    if (readingOn.current === index) reading.current?.abort();
  }, [index]);

  const toTrace = useCallback((points: readonly PlanPagePoint[]) => (index ? runToTrace({ points: [...points] }, index.strokes.pageSize).points : []),
    [index]);

  const polylinesOf = useCallback((value: FollowSelection | null): PlanPagePoint[][] => {
    if (!value) return [];
    if (value.kind === "style") return value.status === "ready" ? value.runs.map((run) => run.points) : [];
    if (value.kind === "path") return [value.paths[value.index]!.points];
    if (value.axis && value.useAxis) return [value.axis.points];
    const run = value.candidates[value.index];
    return run ? [run.points] : [];
  }, []);

  /** Whether a point of the page lies on what is selected, within the tolerance (page points). */
  const onSelection = useCallback((point: PlanPagePoint, tolerance: number) => {
    if (!index || !selection) return false;
    const pageSize = index.strokes.pageSize;
    return polylinesOf(selection).some((points) => points.length > 1 && distanceToPlanTrace({ kind: "length",
      points: points.map((entry) => ({ x: entry.x / pageSize.width, y: entry.y / pageSize.height })) }, point, pageSize) <= tolerance);
  }, [index, polylinesOf, selection]);

  /** `useAxis`: on a two-face pipe, its axis (the default) or, false, the face (« Prendre le bord » chosen before). */
  const selectAt = useCallback((point: PlanPagePoint, tolerance: number, useAxis = true): Outcome => {
    if (!index) return { kind: "said", sentence: SAY.readingStrokes };
    const listed = index.candidates(point, tolerance);
    const picked = index.pickAxis(point, tolerance);
    const axis = isDrawnAxis(picked) ? picked : listed[0] ? index.axisOf(listed[0]) : null;
    // What the tap takes first, too detailed to be kept within the length budget: refused, never another in its place.
    const first = axis ?? listed[0] ?? picked;
    if (first?.unfit) return { kind: "said", sentence: walkIncomplete(first.ends) ? DRAWN_SELECTION_REFUSALS.incomplete : DRAWN_SELECTION_REFUSALS.tooDetailed };
    const candidates = listed.filter((run) => !run.unfit);
    if (!candidates.length && !axis) return { kind: "said", sentence: SAY.noStrokeHere };
    // The face is kept only where there is one to take.
    choose({ kind: "run", anchor: point, candidates, index: 0, axis, useAxis: axis !== null && (useAxis || !candidates.length) });
    return { kind: "selected" };
  }, [choose, index]);

  /** Notes where the tool was tapped on its page, normalised, before anything is read there. */
  const noteTap = useCallback((point: PlanTracePoint) => setTapped({ page, point }), [page]);

  /** A tap of the tool on the plan, in page points: select, take, or the way between two taps. */
  const tap = useCallback((point: PlanPagePoint, tolerance: number, done: (outcome: Outcome) => void) => {
    if (!reader) return done({ kind: "said", sentence: SAY.readingStrokes });
    if (!selection || selection.kind === "style") return done(selectAt(point, tolerance));
    if (!searching && onSelection(point, tolerance)) return done({ kind: "take" });
    setSearch(reader);
    reader.request({ type: "path", from: selection.anchor, point, tolerance }, (answer) => {
      if (answer.type !== "path") return;
      setSearch(null);
      const found = answer.result;
      if (found.status === "found") {
        const base = selection.kind === "path" ? selection.base : selection;
        choose({ kind: "path", anchor: selection.anchor, paths: [found.path, ...found.alternatives], index: 0, base });
        done({ kind: "selected" });
      } else if (found.reason === "not_connected" || found.reason === "same_point") {
        done(selectAt(point, tolerance));
      } else {
        done({ kind: "said", sentence: found.refusal });
      }
    });
  }, [choose, onSelection, reader, searching, selectAt, selection]);

  const nextCandidate = useCallback(() => {
    choose((value) => {
      if (value?.kind !== "run" || value.candidates.length < 2 || !index) return value;
      const next = (value.index + 1) % value.candidates.length;
      const found = index.axisOf(value.candidates[next]!);
      const axis = found && !found.unfit ? found : null;
      return { ...value, index: next, axis, useAxis: axis !== null };
    });
  }, [choose, index]);

  const toggleAxis = useCallback(() => {
    choose((value) => (value?.kind === "run" && value.axis && value.candidates.length ? { ...value, useAxis: !value.useAxis } : value));
  }, [choose]);

  const nextPath = useCallback(() => {
    choose((value) => (value?.kind === "path" && value.paths.length > 1 ? { ...value, index: (value.index + 1) % value.paths.length } : value));
  }, [choose]);

  /**
   * Every run of the page drawn with the pen of the selected run; a refusal comes back as its sentence, and so do the runs
   * left out for being too detailed (their count), the others selected. The answer is laid only over its own reading
   * selection, still current and not ended by a choice of the estimator (`choose`): a late one changes and says nothing.
   */
  const sameStyle = useCallback(async (): Promise<string | null> => {
    if (!index || !selection) return null;
    const base = selection.kind === "run" ? selection : selection.kind === "path" ? selection.base : selection.base;
    const run = base.candidates[base.index];
    // From a pipe's axis, its faces' pen would take both faces: about twice the pipe.
    if (!run || (selection.kind === "run" && selection.axis && selection.useAxis)) return null;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    readingOn.current = index;
    const pending: FollowSelection = { kind: "style", base, status: "reading" };
    setSelection(pending);
    // Only over the reading it answers: any other selection is newer.
    const answer = (next: FollowSelection) => setSelection((value) => (value === pending ? next : value));
    try {
      const result = await index.sameStyle(run, { signal: controller.signal });
      if (controller.signal.aborted || reading.current !== controller) return null;
      if (result.status !== "selected") {
        answer(base);
        return result.refusal;
      }
      if (!result.runs.length && !result.excluded?.length) {
        answer(base);
        return DRAWN_SELECTION_REFUSALS.tooDetailed;
      }
      answer({ kind: "style", base, status: "ready", runs: [...result.runs, ...result.excluded ?? []] });
      if (!result.tooDetailed) return null;
      return uiFill(languageRef.current(result.tooDetailed > 1 ? DRAWN_SELECTION_REFUSALS.tooDetailedLeftOutMany
        : DRAWN_SELECTION_REFUSALS.tooDetailedLeftOutOne), { count: result.tooDetailed });
    } catch {
      return null;
    } finally {
      if (reading.current === controller) reading.current = null;
    }
  }, [index, selection, setSelection]);

  /**
   * Lets go of polylines a take has written or found already measured (normalised, as « Prendre » takes them): each leaves
   * the selection, which is cleared once nothing is left; the rest of a take that stopped stays selected, not measured.
   * Found by value, so the selection may have changed since the take (a take retried later): only what was taken leaves.
   */
  const letGo = useCallback((taken: readonly PlanTracePoint[][]) => {
    if (!taken.length) return;
    // What was taken is no longer pointed: its last tap goes with it.
    setTapped(null);
    const isTaken = (points: readonly PlanPagePoint[]) => {
      const trace = toTrace(points);
      return taken.some((other) => sameTrace(trace, other));
    };
    setSelection((value) => {
      if (!value || (value.kind === "style" && value.status !== "ready")) return value;
      if (value.kind === "style" && value.status === "ready") {
        const runs = value.runs.filter((run) => !isTaken(run.points));
        if (runs.length === value.runs.length) return value;
        return runs.length ? { ...value, runs } : null;
      }
      const lines = polylinesOf(value);
      return lines.length && lines.every(isTaken) ? null : value;
    });
  }, [polylinesOf, setSelection, toTrace]);

  const back = useCallback(() => {
    reading.current?.abort();
    setSelection((value) => (value?.kind === "style" || value?.kind === "path" ? value.base : null));
  }, [setSelection]);

  // Overrides belong to the exact preview. A new tap, another path or a page change never carries them.
  const [overrides, setOverrides] = useState<{ owner: FollowSelection; kept: Set<number> } | null>(null);
  if (overrides && overrides.owner !== selection) setOverrides(null);
  const shown = useMemo<FollowShown | null>(() => {
    if (!selection) return null;
    const base = selection.kind === "run" ? selection : selection.base;
    const axisTaken = selection.kind === "run" && selection.axis !== null && selection.useAxis;
    const selected = searching ? [] : selection.kind === "style" ? selection.status === "ready" ? selection.runs : []
      : selection.kind === "path" ? [selection.paths[selection.index]!]
      : axisTaken ? [selection.axis!] : [base.candidates[base.index]!];
    const exceptions: FollowShown["exceptions"] = [];
    const polylines: PlanTracePoint[][] = [];
    const joins: FollowShown["joins"] = [];
    selected.forEach((line, i) => {
      const points = toTrace(line.points);
      const reason = index?.exclusion?.(line);
      if (reason) {
        const style = selection.kind === "style" && selection.status === "ready" ? selection : null;
        const included = style ? !!style.kept?.has(style.runs[i]) : overrides?.owner === selection && overrides.kept.has(i);
        exceptions.push({ points, reason, included, toggle: () => style ? setSelection(current => {
          if (current !== style) return current;
          const kept = new Set(style.kept);
          const run = style.runs[i];
          if (kept.has(run)) kept.delete(run);
          else kept.add(run);
          return { ...style, kept };
        }) : setOverrides(current => {
          const kept = new Set(current?.owner === selection ? current.kept : []);
          if (kept.has(i)) kept.delete(i);
          else kept.add(i);
          return { owner: selection, kept };
        }) });
        if (!included) return;
      }
      polylines.push(points);
      if ("joins" in line && line.joins) joins.push(...line.joins);
    });
    const pageSize = index?.strokes.pageSize;
    return {
      kind: selection.kind === "style" ? "style" : selection.kind === "path" ? "path" : axisTaken ? "axis" : "run",
      polylines, joins, exceptions, partialReview: selection.kind === "style" && !!index?.partialReview,
      // One overlay per gap up to the preview budget. Still count every gap in the caption.
      inferred: joins.slice(0, 256).map(b => toTrace(b.via ? [b.from, b.via, b.to] : [b.from, b.to])),
      candidates: base.candidates.length,
      candidate: base.index,
      axis: selection.kind === "run" && selection.axis ? { taken: selection.useAxis, widthPt: selection.axis.width } : null,
      paths: selection.kind === "path" ? selection.paths.length : 0,
      path: selection.kind === "path" ? selection.index : 0,
      reading: searching || (selection.kind === "style" && selection.status === "reading"),
      anchor: pageSize ? { x: base.anchor.x / pageSize.width, y: base.anchor.y / pageSize.height } : { x: 0, y: 0 },
    };
  }, [index, overrides, searching, selection, setSelection, toTrace]);
  const tappedAt = active && tapped && tapped.page === page ? tapped.point : null;

  /** The run or the axis under a hovering pointer, before any tap: what a tap there would select. */
  const previewAt = useCallback((point: PlanTracePoint, tolerance: number, done: (points: PlanTracePoint[] | null) => void) => {
    if (!index || !reader || !size) return;
    return reader.request({ type: "preview", point: toPagePoint(point, index.strokes.pageSize), tolerance }, (answer) => {
      if (answer.type === "preview") done(answer.points);
    });
  }, [index, reader, size]);

  // `select`: a selection made for the member (a poste chosen in « Postes compatibles »), never a take: a selection already
  // there is left as it is.
  const select = useCallback((point: PlanPagePoint, tolerance: number, useAxis?: boolean): Outcome | null =>
    (selection ? null : selectAt(point, tolerance, useAxis)), [selectAt, selection]);
  return { selection, shown, tappedAt, tap, noteTap, select, nextCandidate, toggleAxis, nextPath, sameStyle, back, clear, letGo, previewAt };
}
