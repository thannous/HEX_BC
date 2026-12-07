import type { PDFDocumentLoadingTask, PDFPageProxy } from "pdfjs-dist";
import { SegmentIndex } from "./vectors/geometry";
import { cartoucheScale, readPageScale, parseCote } from "./vectors/scale";

export async function openPlanPdf(url: string): Promise<PDFDocumentLoadingTask> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.min.mjs",
    import.meta.url,
  ).toString();
  const root = new URL("/assets/pdfjs/", window.location.origin).href;
  return pdfjs.getDocument({
    url,
    useSystemFonts: true,
    cMapUrl: root + "cmaps/",
    cMapPacked: true,
    standardFontDataUrl: root + "standard_fonts/",
    wasmUrl: root + "wasm/",
    iccUrl: root + "iccs/",
  });
}

export async function inspectPlanPage(page: PDFPageProxy) {
  const viewport = page.getViewport({ scale: 1 }),
    content = await page.getTextContent();
  const texts = content.items.flatMap((item) => {
    if (!("str" in item)) return [];
    const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
    const [a, b, c, d] = viewport.transform,
      [xx, xy, yx, yy] = item.transform;
    return [
      {
        str: item.str,
        x,
        y,
        width: item.width * page.userUnit,
        height: Math.hypot(a * yx + c * yy, b * yx + d * yy),
        angle: Math.atan2(b * xx + d * xy, a * xx + c * xy),
      },
    ];
  });
  const scale = readPageScale({
    texts,
    index: new SegmentIndex([], viewport.width),
    width: viewport.width,
    height: viewport.height,
  });
  const multiple = cartoucheScale(texts).multipleScales;
  // A text-only preview cannot verify dimension lines. Leave a numerical drawing to the estimator or the vector reader.
  const needsDimensions = texts.some((t) => parseCote(t.str) !== null);
  const words = texts.map((item) => item.str).join(" ");
  const written = /\b(?:CCTP|CCAP|DPGF|BPU|cahier des clauses|règlement de consultation)\b/i.test(words);
  const drawing =
    scale.candidates?.length ||
    /\b(?:plan de niveau|plan de masse|coupe [A-Z]-[A-Z]|cartouche|plan architectural)\b/i.test(words);
  const kind = written === Boolean(drawing) ? "inconnu" : written ? "écrit" : "plan";
  return {
    denominator:
      !multiple && !needsDimensions && (scale.status === "verified" || scale.status === "format")
        ? scale.denominator
        : null,
    candidates: scale.candidates ?? [],
    multiple,
    kind,
    width: viewport.width,
    height: viewport.height,
    words,
  };
}
