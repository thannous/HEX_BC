"use client";

import { useEffect, useMemo, useState } from "react";

import type { ReadShownPageLabels, ShownPageLabels } from "@/components/plan-traces/readShownPageLabels";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import type { TracePicked } from "@/lib/takeoff/plan-traces/trace-pick";
import { agreedClue, clueFromLabel, sheetPlaces, type PlanClue } from "@/lib/takeoff/poste-preselection";
import { labelsAlong } from "@/lib/takeoff/poste-preselection-labels";

/**
 * The clue of a tracé picked, read as « Postes compatibles » reads a stroke (PostePreselection): the legible pipe labels
 * printed along it, a surface along its outline, closed; what they agree on, with the sheet's levels and zones. Null while
 * the labels are read, where none is readable, or where the page prints none.
 */
export function useTracePickClue(picked: TracePicked | null, reader: ReadShownPageLabels | null | undefined,
  size: { width: number; height: number } | null, planName: string | null): PlanClue | null {
  const [read, setRead] = useState<{ reader: ReadShownPageLabels; labels: ShownPageLabels | null } | null>(null);
  const needed = picked !== null;
  useEffect(() => {
    if (!reader || !needed) return;
    let live = true;
    void reader().then((labels) => { if (live) setRead({ reader, labels }); }, () => { if (live) setRead({ reader, labels: null }); });
    return () => { live = false; };
  }, [needed, reader]);
  const labels = read && read.reader === reader ? read.labels : null;
  return useMemo(() => {
    if (!picked || !size || !labels || labels.status !== "read") return null;
    const toPage = (points: readonly PlanTracePoint[]) => points.map((point) => ({ x: point.x * size.width, y: point.y * size.height }));
    const outline = picked.kind === "surface" && picked.points.length > 2 ? [...picked.points, picked.points[0]!] : picked.points;
    const places = sheetPlaces(planName, labels.lines);
    const along = labelsAlong(labels.labels.filter((label) => !label.superposed), [toPage(outline)]).slice(0, 12);
    return agreedClue(along.map((label) => clueFromLabel(label.text, { measure: picked.kind, places })));
  }, [labels, picked, planName, size]);
}
