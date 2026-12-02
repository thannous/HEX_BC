import type { PipeTraceReceipt } from "@/lib/takeoff/pipe-trace-contracts";
import { createPagePipeTraceIndex, pipeTraceScaleUsable } from "@/lib/takeoff/pipe-trace-scale";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";

type Page = TakeoffVectorReadingResponse["pages"][number];

export function receiptMatchesPage(page: Page, receipt: PipeTraceReceipt) {
  const sheet = page.pipe_trace_sheet;
  return !!sheet?.retained && sheet.scale_usable && sheet.revision === receipt.revision
    && sheet.source_sha256 === receipt.source_sha256 && sheet.index === receipt.source_index
    && page.id === receipt.page_id && page.plan_file_id === receipt.plan_file_id && page.source_page === receipt.source_page;
}

/** Replay the recorded branch decisions. Paint only if every segment still matches the receipt. */
export function resolveValidatedPipePath(page: Page, receipt: PipeTraceReceipt, pdfHash: string) {
  if (!receiptMatchesPage(page, receipt) || pdfHash !== receipt.source_sha256) return null;
  const route = createPagePipeTraceIndex(page.items, page.reading.scale).trace(receipt.seed_id, receipt.choices);
  if (!route || route.scale.denominator !== receipt.scale.denominator || route.scale.zone !== receipt.scale.zone
    || route.scale.status !== receipt.scale.status || !pipeTraceScaleUsable(page.reading.scale, route.segments.map(axis => axis.segment_m), route.zoneIndex)
    || route.junctions.length || route.segments.length !== receipt.segments.length
    || Math.abs(route.length_m - receipt.length_m) > 0.0001) return null;
  return route.segments.every((segment, i) => {
    const saved = receipt.segments[i];
    return segment.id === saved.id && segment.network === receipt.network && segment.itemId === saved.itemId
      && segment.segmentIndex === saved.segmentIndex && segment.segment_m.every((value, j) => value === saved.segment_m[j]);
  }) ? route.segments : null;
}
