"use client";

import { useEffect, useMemo, useState } from "react";

import type { ReadShownPageStrokes } from "@/components/plan-traces/readShownPageStrokes";
import type { DrawnStrokes } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { createDrawnSelectionIndex, type DrawnSelectionIndex } from "@/lib/takeoff/plan-traces/drawn-selection";
import { HAND_MEASURE_SENTENCES as SAY } from "@/lib/takeoff/plan-traces/hand-measures";

import type { HandStrokes } from "./handMeasuresContext";

/**
 * The printed strokes of the page shown, read in the browser once per page the viewer loaded (its reader is memoised per
 * pdf.js page), when a tool first needs them, and indexed for every selection tool (createDrawnSelectionIndex: the run
 * under a tap, the candidates, a snap, a path, the same style, a pipe's axis). A reading that failed is not kept: the
 * tool turned on again, or « Réessayer », reads the page again. Tracing never waits for it.
 */

type Strokes = Promise<HandStrokes>;
const indexes = new WeakMap<DrawnStrokes, DrawnSelectionIndex>();
const strokesRead = new WeakMap<ReadShownPageStrokes, Strokes>();

function readStrokes(reader: ReadShownPageStrokes): Strokes {
  const known = strokesRead.get(reader);
  if (known) return known;
  const reading: Strokes = reader(new AbortController().signal).then((read): HandStrokes => {
    if (read.status === "too_dense") return { status: "refused", sentence: read.refusal, reason: "too_dense" };
    if (read.strokes.count === 0) return { status: "refused", sentence: SAY.noStrokes, reason: "no_strokes" };
    let index = indexes.get(read.strokes);
    if (!index) {
      index = createDrawnSelectionIndex(read.strokes);
      indexes.set(read.strokes, index);
    }
    return { status: "read", index };
  }).catch((): HandStrokes => {
    strokesRead.delete(reader);
    return { status: "refused", sentence: SAY.strokesFailed, reason: "failed", retry: true };
  });
  strokesRead.set(reader, reading);
  return reading;
}

export function useHandStrokes(reader: ReadShownPageStrokes | null, needed: boolean) {
  const [strokes, setStrokes] = useState<{ reader: ReadShownPageStrokes | null; state: HandStrokes }>({ reader: null, state: { status: "idle" } });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!needed) return;
    if (!reader) {
      setStrokes({ reader: null, state: { status: "refused", sentence: SAY.strokesFailed, reason: "failed" } });
      return;
    }
    let active = true;
    // A page read stays read; a reading that failed is read again.
    setStrokes((current) => (current.reader === reader && (current.state.status === "read"
      || (current.state.status === "refused" && !current.state.retry)) ? current : { reader, state: { status: "reading" } }));
    void readStrokes(reader).then((state) => {
      if (active) setStrokes({ reader, state });
    });
    return () => {
      active = false;
    };
  }, [needed, reader, attempt]);
  const state = useMemo<HandStrokes>(() => (strokes.reader === reader ? strokes.state : { status: "idle" }), [strokes, reader]);
  return { strokes: state, retry: () => setAttempt((count) => count + 1) };
}
