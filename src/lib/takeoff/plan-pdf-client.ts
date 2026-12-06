import type { PDFDocumentLoadingTask, PDFPageProxy } from "pdfjs-dist";
import { SegmentIndex } from "./vectors/geometry";
import { cartoucheScale, readPageScale } from "./vectors/scale";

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
    return [
      {
        str: item.str,
        x,
        y,
        width: item.width * page.userUnit,
        height: item.height * page.userUnit,
        angle: Math.atan2(item.transform[1], item.transform[0]) - (viewport.rotation * Math.PI) / 180,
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
  const words = texts.map((item) => item.str).join(" ");
  const written = /\b(?:CCTP|CCAP|DPGF|BPU|cahier des clauses|règlement de consultation)\b/i.test(words);
  const drawing =
    scale.candidates?.length ||
    /\b(?:plan de niveau|plan de masse|coupe [A-Z]-[A-Z]|cartouche|plan architectural)\b/i.test(words);
  const kind = written === Boolean(drawing) ? "inconnu" : written ? "écrit" : "plan";
  return {
    denominator:
      !multiple && (scale.status === "verified" || scale.status === "format") ? scale.denominator : null,
    candidates: scale.candidates ?? [],
    multiple,
    kind,
    width: viewport.width,
    height: viewport.height,
    words,
  };
}
