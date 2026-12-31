"use client";

import { useEffect, useMemo, useState } from "react";

import type { ReadShownPageLabels } from "@/components/plan-traces/readShownPageLabels";
import type { ReadShownPageStrokes } from "@/components/plan-traces/readShownPageStrokes";
import { sameCountPage } from "@/lib/takeoff/count-marks-view";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { printedHandScales } from "@/lib/takeoff/plan-traces/scale";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";
import { cartoucheScale, parseCote, type Cote } from "@/lib/takeoff/vectors/scale";

type Reading = { texts: readonly VectorText[]; cotes: Cote[]; checking: boolean; tooDense?: boolean };
const empty: Reading = { texts: [], cotes: [], checking: false };

/** A page opened manually may have no stored vector reading. Compare its visible dimensions against a single
 * labelled scale. Never write on open, infer a ratio for another page or transfer ownership of the viewer's arrays. */
export function usePrintedHandScales(reader: ReadShownPageLabels | undefined, size: PlanPageSize | null,
  strokes?: ReadShownPageStrokes) {
  const source = useMemo(() => reader && size ? { reader, size, strokes } : null, [reader, size, strokes]);
  const [read, setRead] = useState<{ source: typeof source; value: Reading } | null>(null);
  useEffect(() => {
    if (!source) return;
    const controller = new AbortController();
    const { signal } = controller;
    let worker: Worker | undefined;
    let texts: readonly VectorText[] = [];
    const publish = (cotes: Cote[] = [], checking = false, tooDense = false) => {
      if (!checking) worker?.terminate();
      if (!signal.aborted) setRead({ source, value: { texts, cotes, checking, tooDense } });
    };
    void source.reader().then(async page => {
      if (signal.aborted) return;
      texts = page.status === "read" ? page.texts ?? [] : [];
      const { scale, multipleScales } = cartoucheScale(texts);
      if (!scale?.labelled || multipleScales || !source.strokes || typeof Worker === "undefined" ||
          !texts.some(text => parseCote(text.str))) return publish();
      publish([], true);
      const drawing = await source.strokes(signal);
      if (signal.aborted) return;
      if (drawing.status === "too_dense") return publish([], false, true);
      if (!sameCountPage(source.size, drawing.strokes.pageSize)) return publish();
      const { segments, clippedEnds } = drawing.strokes;
      worker = new Worker(new URL("../../../workers/printed-dimensions.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = (event: MessageEvent<Cote[]>) => publish(event.data);
      worker.onerror = () => publish();
      worker.postMessage({ texts, denominator: scale.denominator, segments, clippedEnds });
    }).catch(() => publish());
    return () => {
      controller.abort();
      worker?.terminate();
    };
  }, [source]);
  const value = source && read?.source === source ? read.value : empty;
  return useMemo(() => {
    const { multipleScales, scale } = cartoucheScale(value.texts);
    const checking = Boolean(source && value === empty) || value.checking;
    const contradicted = value.cotes.some(cote => !cote.consistent);
    return {
      multiple: multipleScales,
      scales: size ? printedHandScales(value.texts, size) : [],
      labelled: Boolean(scale?.labelled),
      cotes: value.cotes,
      tooDense: value.tooDense,
      checking,
      contradicted,
      canType: !checking && !multipleScales && !contradicted,
    };
  }, [source, size, value]);
}
