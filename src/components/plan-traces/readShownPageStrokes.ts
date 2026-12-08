import type { PDFPageProxy } from "pdfjs-dist";

import type { DrawnStrokesReading } from "@/lib/takeoff/plan-traces/drawn-strokes";
import { readPageDrawnStrokes, type DrawnStrokesOptionalContent, type DrawnStrokesPdfJs } from "@/lib/takeoff/plan-traces/drawn-strokes-pdf";

/** Reads the printed strokes of the page a viewer shows; aborted by its signal. */
export type ReadShownPageStrokes = (signal: AbortSignal) => Promise<DrawnStrokesReading>;

/**
 * The strokes of the page a viewer has loaded, read in the browser with the pdf.js module the viewer itself loaded
 * (plan-pdf-client.ts imports `pdfjs-dist`: the same library and worker), and the layers the viewer shows now. The page
 * is the viewer's own proxy: nothing is fetched again.
 */
export function shownPageStrokesReader(page: PDFPageProxy,
  optionalContent: (() => Promise<DrawnStrokesOptionalContent | null>) | undefined): ReadShownPageStrokes {
  return async (signal) => {
    const pdfjs = await import("pdfjs-dist");
    signal.throwIfAborted();
    const config = optionalContent ? await optionalContent().catch(() => null) : null;
    signal.throwIfAborted();
    return readPageDrawnStrokes(pdfjs as unknown as DrawnStrokesPdfJs, page, { optionalContent: config, signal });
  };
}
