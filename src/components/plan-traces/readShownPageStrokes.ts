import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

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
  return (page: PDFPageProxy, document?: PDFDocumentProxy): ReadShownPageStrokes => async (signal) => {
    signal.throwIfAborted();
    const config = optionalContent ? await optionalContent() : null;
    signal.throwIfAborted();
    // The configuration can be mutable or a one-shot iterable. Use one snapshot for the
    // cache key and the walk, even if a layer changes while pdf.js gets the operators.
    const groups = config ? [...config] : [];
    const hiddenLayers = hiddenOptionalContent(groups);
    const names = new Map(groups.map(([id, group]) => [String(id), group?.name]));
    const layers = JSON.stringify([[...hiddenLayers].sort(), [...names]]);
    let entry = recent.get(page);
    recent.delete(page);
    if (!entry || entry.layers !== layers || entry.controller.signal.aborted) {
      const controller = new AbortController();
      const result = import("pdfjs-dist").then(async (pdfjs) => {
        controller.signal.throwIfAborted();
        const readPage = (target: PDFPageProxy) => readPageDrawnStrokes(pdfjs as unknown as DrawnStrokesPdfJs, target, { hiddenLayers, signal: controller.signal });
        // Rendering deliberately tolerates damage. For measuring, pdf.js must report an interrupted
        // operator list. Reuse the open document's bytes and leave the displayed page untouched.
        const strictRead = async (source: PDFDocumentProxy) => {
          const data = await source.getData();
          controller.signal.throwIfAborted();
          const root = typeof window === "undefined" ? undefined : new URL("/assets/pdfjs/", window.location.origin).href;
          const task = pdfjs.getDocument({ data, stopAtErrors: true, useSystemFonts: true,
            ...(root && { cMapUrl: root + "cmaps/", cMapPacked: true, standardFontDataUrl: root + "standard_fonts/",
              wasmUrl: root + "wasm/", iccUrl: root + "iccs/" }) });
          try {
            const strictPage = await (await task.promise).getPage(page.pageNumber);
            controller.signal.throwIfAborted();
            // pdf.js 6.5 resolves getOperatorList with the preceding chunks before rejecting
            // on a worker error. Only the stream completion distinguishes that from success.
            // This fresh page has a single intent. Fail closed if the pinned pdf.js changes.
            const list = strictPage.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
            type Intent = { streamReader?: { closed?: Promise<void> } };
            const intents = (strictPage as unknown as { _intentStates?: Map<string, Intent> })._intentStates;
            const closed = intents?.size === 1 ? intents.values().next().value?.streamReader?.closed : undefined;
            await Promise.all([list, closed ?? Promise.reject(new Error("PDF stream completion unavailable"))]);
            // The identical request in the adapter reuses this page's completed list.
            return await readPage(strictPage);
          } finally {
            await task.destroy();
          }
        };
        const read = document ? await strictRead(document) : await readPage(page);
        if (read.status !== "read" || !names.size) return read;
        const styles = read.strokes.styles.map(style => style.layer && names.get(style.layer)
          ? { ...style, layerName: names.get(style.layer) } : style);
        return { ...read, strokes: { ...read.strokes, styles } };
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
