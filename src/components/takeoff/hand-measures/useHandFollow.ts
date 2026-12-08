"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { DrawnAxis } from "@/lib/takeoff/plan-traces/drawn-axis";
import type { DrawnPath } from "@/lib/takeoff/plan-traces/drawn-path";
import { runToTrace, type DrawnRun } from "@/lib/takeoff/plan-traces/drawn-run";
import { isDrawnAxis, type DrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { distanceToPlanTrace, type PlanPagePoint, type PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";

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
 */

type RunSelection = { kind: "run"; anchor: PlanPagePoint; candidates: DrawnRun[]; index: number; axis: DrawnAxis | null; useAxis: boolean };
type PathSelection = { kind: "path"; anchor: PlanPagePoint; paths: DrawnPath[]; index: number; base: RunSelection };
type StyleSelection =
  | { kind: "style"; base: RunSelection; status: "reading" }
  | { kind: "style"; base: RunSelection; status: "ready"; runs: DrawnRun[]; length: number };
export type FollowSelection = RunSelection | PathSelection | StyleSelection;

export type FollowShown = {
  kind: "run" | "axis" | "path" | "style";
  /** The polylines « Prendre » lays, normalised to the page. */
  polylines: PlanTracePoint[][];
  /** Runs under the first tap, when more than one: « Trait suivant » steps through them. */
  candidates: number;
  candidate: number;
  /** A two-face pipe: whether its axis is taken (its face being the alternative). */
  axis: { taken: boolean; widthPt: number } | null;
  /** Other ways between the two taps. */
  paths: number;
  path: number;
  reading: boolean;
};

type Outcome = { kind: "selected" } | { kind: "take" } | { kind: "said"; sentence: string };

type Update = FollowSelection | null | ((value: FollowSelection | null) => FollowSelection | null);

export function useHandFollow({ index, size, active }: { index: DrawnSelectionIndex | null; size: PlanPageSize | null; active: boolean }) {
  // A selection belongs to its tool and to the strokes it was made on: kept with them, it is read through them, so a tap
  // made the instant the strokes arrive is never undone by a late clean-up (an effect would run after the tap).
  const [held, setHeld] = useState<{ index: DrawnSelectionIndex | null; selection: FollowSelection | null }>({ index: null, selection: null });
  if (!active && held.selection) setHeld({ index: held.index, selection: null });
  const selection = active && held.index === index ? held.selection : null;
  const setSelection = useCallback((next: Update) => setHeld((current) => ({ index,
    selection: typeof next === "function" ? next(current.index === index ? current.selection : null) : next })), [index]);
  const reading = useRef<AbortController | null>(null);
  /** The strokes the reading of a same style was asked on. */
  const readingOn = useRef<DrawnSelectionIndex | null>(null);

  const clear = useCallback(() => {
    reading.current?.abort();
    reading.current = null;
    setSelection(null);
  }, [setSelection]);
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

  const selectAt = useCallback((point: PlanPagePoint, tolerance: number): Outcome => {
    if (!index) return { kind: "said", sentence: SAY.readingStrokes };
    const candidates = index.candidates(point, tolerance);
    const picked = index.pickAxis(point, tolerance);
    const axis = isDrawnAxis(picked) ? picked : candidates[0] ? index.axisOf(candidates[0]) : null;
    if (!candidates.length && !axis) return { kind: "said", sentence: SAY.noStrokeHere };
    setSelection({ kind: "run", anchor: point, candidates, index: 0, axis, useAxis: axis !== null });
    return { kind: "selected" };
  }, [index, setSelection]);

  /** A tap of the tool on the plan, in page points: select, take, or the way between two taps. */
  const tap = useCallback((point: PlanPagePoint, tolerance: number): Outcome => {
    if (!index) return { kind: "said", sentence: SAY.readingStrokes };
    if (!selection || selection.kind === "style") return selectAt(point, tolerance);
    if (onSelection(point, tolerance)) return { kind: "take" };
    const found = index.path(selection.anchor, point, tolerance);
    if (found.status === "found") {
      const base = selection.kind === "path" ? selection.base : selection;
      setSelection({ kind: "path", anchor: selection.anchor, paths: [found.path, ...found.alternatives], index: 0, base });
      return { kind: "selected" };
    }
    // No stroke under the second tap: said, the selection kept. Another network: its own run is selected.
    if (found.reason === "no_end") return { kind: "said", sentence: found.refusal };
    if (found.reason === "not_connected" || found.reason === "same_point") return selectAt(point, tolerance);
    return { kind: "said", sentence: found.refusal };
  }, [index, onSelection, selectAt, selection, setSelection]);

  const nextCandidate = useCallback(() => {
    setSelection((value) => {
      if (value?.kind !== "run" || value.candidates.length < 2 || !index) return value;
      const next = (value.index + 1) % value.candidates.length;
      const axis = index.axisOf(value.candidates[next]!);
      return { ...value, index: next, axis, useAxis: axis !== null };
    });
  }, [index, setSelection]);

  const toggleAxis = useCallback(() => {
    setSelection((value) => (value?.kind === "run" && value.axis && value.candidates.length ? { ...value, useAxis: !value.useAxis } : value));
  }, [setSelection]);

  const nextPath = useCallback(() => {
    setSelection((value) => (value?.kind === "path" && value.paths.length > 1 ? { ...value, index: (value.index + 1) % value.paths.length } : value));
  }, [setSelection]);

  /** Every run of the page drawn with the pen of the selected run; a refusal comes back as its sentence. */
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
    setSelection({ kind: "style", base, status: "reading" });
    try {
      const result = await index.sameStyle(run, { signal: controller.signal });
      if (controller.signal.aborted) return null;
      if (result.status === "too_many") {
        setSelection(base);
        return result.refusal;
      }
      setSelection({ kind: "style", base, status: "ready", runs: result.runs, length: result.length });
      return null;
    } catch {
      return null;
    } finally {
      if (reading.current === controller) reading.current = null;
    }
  }, [index, selection, setSelection]);

  /** Keeps selected only the polylines at these positions of what is shown (a take that stopped: the rest not measured). */
  const keepOnly = useCallback((positions: readonly number[]) => {
    const kept = new Set(positions);
    setSelection((value) => {
      if (value?.kind !== "style" || value.status !== "ready") return value;
      const runs = value.runs.filter((_, position) => kept.has(position));
      return runs.length ? { ...value, runs, length: runs.reduce((sum, run) => sum + run.length, 0) } : null;
    });
  }, [setSelection]);

  const back = useCallback(() => {
    reading.current?.abort();
    setSelection((value) => (value?.kind === "style" || value?.kind === "path" ? value.base : null));
  }, [setSelection]);

  const shown = useMemo<FollowShown | null>(() => {
    if (!selection) return null;
    const polylines = polylinesOf(selection).map(toTrace);
    const base = selection.kind === "run" ? selection : selection.base;
    const axisTaken = selection.kind === "run" && selection.axis !== null && selection.useAxis;
    return {
      kind: selection.kind === "style" ? "style" : selection.kind === "path" ? "path" : axisTaken ? "axis" : "run",
      polylines,
      candidates: base.candidates.length,
      candidate: base.index,
      axis: selection.kind === "run" && selection.axis ? { taken: selection.useAxis, widthPt: selection.axis.width } : null,
      paths: selection.kind === "path" ? selection.paths.length : 0,
      path: selection.kind === "path" ? selection.index : 0,
      reading: selection.kind === "style" && selection.status === "reading",
    };
  }, [polylinesOf, selection, toTrace]);

  /** The run or the axis under a hovering pointer, before any tap: what a tap there would select. */
  const previewAt = useCallback((point: PlanPagePoint, tolerance: number): PlanTracePoint[] | null => {
    if (!index || !size) return null;
    const picked = index.pickAxis(point, tolerance);
    return picked ? toTrace(picked.points) : null;
  }, [index, size, toTrace]);

  return { selection, shown, tap, nextCandidate, toggleAxis, nextPath, sameStyle, back, clear, keepOnly, previewAt };
}
