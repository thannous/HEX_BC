import type { PDFPageProxy } from "pdfjs-dist";

import { readDrawnStrokes, type DrawnStrokesOps, type DrawnStrokesReading } from "@/lib/takeoff/plan-traces/drawn-strokes";

/**
 * The thin adapter the plan's screen calls: the printed strokes of a page pdf.js has already loaded, read in the browser.
 * Client-safe: it imports only pdf.js's types, and is handed the pdf.js module the viewer loaded (plan-pdf-client.ts
 * imports the modern build, `pdfjs-dist`; a test in Node passes the legacy build), so the same library and worker serve
 * both the rendering and this reading.
 *
 * - The operator list is asked with annotations disabled (AnnotationMode.DISABLE), as the server reader asks it: a form
 *   field or a comment drawn over the plan is no stroke of it. pdf.js builds that list in its worker (a list of its own,
 *   cached apart from the one the canvas rendered) and sends it to the page's thread; only the walk runs here, in slices.
 * - The layers hidden are read from the document's optional-content configuration at the time of the call (what the
 *   viewer shows: pdf.js's default state, or the state the viewer set); without a configuration nothing is hidden.
 */

/** What the adapter uses of the pdf.js module: its OPS table and AnnotationMode. */
export type DrawnStrokesPdfJs = { OPS: DrawnStrokesOps; AnnotationMode: { DISABLE: number } };

/** What it uses of a pdf.js optional-content configuration: iterating it gives each group's id and visibility. */
export type DrawnStrokesOptionalContent = Iterable<[unknown, { visible?: boolean; name?: string | null }]>;

/** The ids of the optional-content groups a configuration hides. */
export function hiddenOptionalContent(config: DrawnStrokesOptionalContent | null | undefined): Set<string> {
  const hidden = new Set<string>();
  if (!config) return hidden;
  for (const [id, group] of config) if (group && group.visible === false) hidden.add(String(id));
  return hidden;
}

export async function readPageDrawnStrokes(pdfjs: DrawnStrokesPdfJs, page: Pick<PDFPageProxy, "getViewport" | "getOperatorList">,
  options: ({ optionalContent: DrawnStrokesOptionalContent | null } | { hiddenLayers: ReadonlySet<string> }) & {
    signal?: AbortSignal; sliceMs?: number; pause?: () => Promise<void>; maxSegments?: number;
  }): Promise<DrawnStrokesReading> {
  const hiddenLayers = "hiddenLayers" in options ? options.hiddenLayers : hiddenOptionalContent(options.optionalContent);
  const viewport = page.getViewport({ scale: 1 });
  const list = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
  options.signal?.throwIfAborted();
  return readDrawnStrokes({
    fnArray: list.fnArray, argsArray: list.argsArray, ops: pdfjs.OPS,
    viewportTransform: viewport.transform, pageSize: { width: viewport.width, height: viewport.height },
    hiddenLayers, maxSegments: options.maxSegments,
  }, { signal: options.signal, sliceMs: options.sliceMs, pause: options.pause });
}
