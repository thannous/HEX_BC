import type { PDFPageProxy } from "pdfjs-dist";

import { labelNamesOtherThing, PRESELECTION_LABEL_BLOCKS } from "@/lib/takeoff/poste-preselection";
import { hiddenOptionalContent, type DrawnStrokesOptionalContent } from "@/lib/takeoff/plan-traces/drawn-strokes-pdf";
import { readLabelBlocks, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";

/**
 * The printed text of the page a viewer shows, read in the browser from the viewer's own pdf.js page (nothing fetched
 * again): its pipe labels (vectors/labels.ts readLabelBlocks: network, material, size) and its text lines, in page points
 * at scale 1, as the strokes the hand measures read (readShownPageStrokes.ts). « Postes compatibles » reads its clue there,
 * so a block its own reader reads a network or a size in is a label too (« Cuivre 20/22 EF », « 20/22 »), and a line
 * naming a network after its size starts another (poste-preselection.ts PRESELECTION_LABEL_BLOCKS).
 *
 * pdf.js gives a page's text whatever the optional content that holds it: a page that hides a layer could give a label
 * nobody sees, so it gives none (as count-mark-labels.ts labelPageReadable). A page without text (a scan) gives none.
 */
export type ShownPageLabels = { status: "read"; labels: LabelBlock[]; lines: string[]; texts?: VectorText[] } | { status: "none"; reason: "hidden_layer" | "no_text" };
export type ReadShownPageLabels = () => Promise<ShownPageLabels>;

export function shownPageLabelsReader(page: PDFPageProxy,
  optionalContent: (() => Promise<DrawnStrokesOptionalContent | null>) | undefined): ReadShownPageLabels {
  let read: Promise<ShownPageLabels> | null = null;
  return () => {
    read ??= (async (): Promise<ShownPageLabels> => {
      const config = optionalContent ? await optionalContent().catch(() => null) : null;
      if (hiddenOptionalContent(config).size > 0) return { status: "none", reason: "hidden_layer" };
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const [a, b, c, d] = viewport.transform;
      const texts: VectorText[] = content.items.flatMap((item) => {
        if (!("str" in item) || !item.str.trim()) return [];
        const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
        const [xx, xy, yx, yy] = item.transform;
        return [{ str: item.str, x, y, width: item.width * page.userUnit, height: Math.hypot(a * yx + c * yy, b * yx + d * yy),
          angle: Math.atan2(b * xx + d * xy, a * xx + c * xy) }];
      });
      if (!texts.length) return { status: "none", reason: "no_text" };
      return { status: "read", labels: readLabelBlocks(texts, PRESELECTION_LABEL_BLOCKS)
        .filter((block) => !labelNamesOtherThing(block)), lines: texts.map((text) => text.str), texts };
    })().catch((caught: unknown) => {
      read = null;
      throw caught;
    });
    return read;
  };
}
