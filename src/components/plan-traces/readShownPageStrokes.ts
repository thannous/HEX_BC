import type { PDFPageProxy } from "pdfjs-dist";

import type { DrawnStrokesReading } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { hiddenOptionalContent, readPageDrawnStrokes, type DrawnStrokesOptionalContent, type DrawnStrokesPdfJs } from "@/lib/takeoff/plan-traces/drawn-strokes-pdf";

/** Reads the printed strokes of the page a viewer shows; aborted by its signal. */
export type ReadShownPageStrokes = (signal: AbortSignal) => Promise<DrawnStrokesReading>;

type Entry = {
  layers: string;
  result: Promise<DrawnStrokesReading>;
  controller: AbortController;
  readers: number;
  settled: boolean;
};

// A cancelled pipe lookup need not cancel a hand measure reading the same strokes.
function join(entry: Entry, signal: AbortSignal) {
  entry.readers++;
  return new Promise<DrawnStrokesReading>((resolve, reject) => {
    const abort = () => {
      if (--entry.readers === 0 && !entry.settled) entry.controller.abort();
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    const leave = () => {
      signal.removeEventListener("abort", abort);
      if (!signal.aborted) entry.readers--;
    };
    entry.result.then(value => { leave(); resolve(value); }, error => { leave(); reject(error); });
  });
}

/** Owned by one open document. Keep only the two most recent pages, including image-only pages.
 * A new PDF proxy or another set of visible layers must never reuse the previous drawing. */
export function createShownPageStrokesReader(optionalContent?: () => Promise<DrawnStrokesOptionalContent | null>) {
  const recent = new Map<PDFPageProxy, Entry>();
  return (page: PDFPageProxy): ReadShownPageStrokes => async (signal) => {
    signal.throwIfAborted();
    const config = optionalContent ? await optionalContent() : null;
    signal.throwIfAborted();
    // The configuration can be mutable or a one-shot iterable. Use one snapshot for the
    // cache key and the walk, even if a layer changes while pdf.js gets the operators.
    const hiddenLayers = hiddenOptionalContent(config);
    const layers = JSON.stringify([...hiddenLayers].sort());
    let entry = recent.get(page);
    recent.delete(page);
    if (!entry || entry.layers !== layers || entry.controller.signal.aborted) {
      const controller = new AbortController();
      const result = import("pdfjs-dist").then((pdfjs) => {
        controller.signal.throwIfAborted();
        return readPageDrawnStrokes(pdfjs as unknown as DrawnStrokesPdfJs, page, { hiddenLayers, signal: controller.signal });
      });
      const created = { layers, result, controller, readers: 0, settled: false };
      result.then(() => { created.settled = true; }, () => {
        if (recent.get(page) === created) recent.delete(page);
      });
      entry = created;
    }
    recent.set(page, entry);
    if (recent.size > 2) recent.delete(recent.keys().next().value!);
    return join(entry, signal);
  };
}
