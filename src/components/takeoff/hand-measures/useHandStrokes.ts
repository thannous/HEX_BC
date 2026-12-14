"use client";

import { useEffect, useMemo, useState } from "react";

import type { ReadShownPageLabels } from "@/components/plan-traces/readShownPageLabels";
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

type Source = { reader: ReadShownPageStrokes; printed?: ReadShownPageLabels };
const indexes = new WeakMap<DrawnStrokes, { printed?: ReadShownPageLabels; index: DrawnSelectionIndex }>();
const strokesRead = new WeakMap<ReadShownPageStrokes, ReturnType<ReadShownPageStrokes>>();

async function readStrokes({ reader, printed }: Source): Promise<HandStrokes> {
  try {
    let reading = strokesRead.get(reader);
    if (!reading) {
      reading = reader(new AbortController().signal);
      strokesRead.set(reader, reading);
    }
    const read = await reading;
    if (read.status === "too_dense") return { status: "refused", sentence: read.refusal, reason: "too_dense" };
    if (read.strokes.count === 0) return { status: "refused", sentence: SAY.noStrokes, reason: "no_strokes" };
    const stored = indexes.get(read.strokes);
    if (stored && stored.printed === printed) return { status: "read", index: stored.index };
    // Only the follow tool needs labels. If text is hidden or unreadable the printed ink is still usable.
    const page = await printed?.().catch(() => null);
    const index = createDrawnSelectionIndex(read.strokes, page?.status === "read" ? page.labels : undefined,
      page?.status === "read" ? page.texts : undefined);
    if (page !== null) indexes.set(read.strokes, { printed, index });
    return { status: "read", index };
  } catch {
    strokesRead.delete(reader);
    return { status: "refused", sentence: SAY.strokesFailed, reason: "failed", retry: true };
  }
}

export function useHandStrokes(reader: ReadShownPageStrokes | null, needed: boolean, printed?: ReadShownPageLabels) {
  const source = useMemo(() => reader ? { reader, printed } : null, [reader, printed]);
  const [strokes, setStrokes] = useState<{ source: Source | null; state: HandStrokes }>({ source: null, state: { status: "idle" } });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!needed) return;
    if (!source) {
      setStrokes({ source: null, state: { status: "refused", sentence: SAY.strokesFailed, reason: "failed" } });
      return;
    }
    let active = true;
    // A page read stays read; a reading that failed is read again.
    setStrokes((current) => (current.source === source && (current.state.status === "read"
      || (current.state.status === "refused" && !current.state.retry)) ? current : { source, state: { status: "reading" } }));
    void readStrokes(source).then((state) => {
      if (active) setStrokes({ source, state });
    });
    return () => {
      active = false;
    };
  }, [needed, source, attempt]);
  const state = useMemo<HandStrokes>(() => (strokes.source === source ? strokes.state : { status: "idle" }), [strokes, source]);
  return { strokes: state, retry: () => setAttempt((count) => count + 1) };
}
