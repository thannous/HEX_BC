"use client";

import { useEffect, useMemo, useState } from "react";

import type { ReadShownPageLabels } from "@/components/plan-traces/readShownPageLabels";
import type { PlanPageSize } from "@/lib/takeoff/plan-traces/geometry";
import { printedHandScales, type RatioHandScale } from "@/lib/takeoff/plan-traces/scale";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";

const NONE: readonly RatioHandScale[] = [];

/**
 * The scales the shown page prints, for a page without a scale and without an automatic reading (#1189). The reader is the
 * viewer's own, memoised per page; pass none where the ratio is not wanted. A page without readable text (a scan, a hidden
 * layer, a reading that failed) offers none: pointing a dimension remains.
 */
export function usePrintedHandScales(reader: ReadShownPageLabels | undefined, size: PlanPageSize | null) {
  const [read, setRead] = useState<{ reader: ReadShownPageLabels; texts: readonly VectorText[] } | null>(null);
  useEffect(() => {
    if (!reader) return;
    let active = true;
    void reader().then((page) => {
      if (active) setRead({ reader, texts: page.status === "read" ? page.texts ?? [] : [] });
    }, () => undefined);
    return () => {
      active = false;
    };
  }, [reader]);
  const texts = reader && read?.reader === reader ? read.texts : null;
  return useMemo(() => (texts && size ? printedHandScales(texts, size) : NONE), [size, texts]);
}
