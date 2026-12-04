import { useEffect, useRef, useState, type RefObject } from "react";
import type { PDFDocumentLoadingTask, PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";

import { AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES } from "@/lib/affaires/intake";
import { pdfCanvasPixels, pdfCanvasScale } from "@/lib/takeoff/pdf-page-geometry";
import type { ReviewedDpgfZone } from "@/lib/imports/pdf-zone-contract";

type RegionPdf = { document: PDFDocumentProxy; annotationMode: number };
type OpenedPdf = { pdf: RegionPdf } | { error: string };
type PaintedPage = { source: PDFPageProxy; width: number; height: number; displayWidth: number };
type PageState = { page: PaintedPage } | { error: string };

export function useTabularPdfRegionDocument(fileRequest: Promise<File | null>) {
  const [state, setState] = useState<OpenedPdf | null>(null);

  useEffect(() => {
    let active = true;
    let task: PDFDocumentLoadingTask | undefined;

    async function open() {
      const file = await fileRequest;
      if (!active) return;
      if (!file) {
        setState({ error: "Impossible de charger le fichier PDF." });
        return;
      }
      if (file.size === 0 || file.size > AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES) {
        setState({ error: file.size === 0 ? "Ce PDF est vide." : "Ce PDF dépasse la limite de 50 Mo." });
        return;
      }

      const [bytes, pdfjs] = await Promise.all([file.arrayBuffer(), import("pdfjs-dist")]);
      if (!active) return;
      pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();
      const assets = new URL("/assets/pdfjs/", window.location.origin).href;
      task = pdfjs.getDocument({
        data: new Uint8Array(bytes),
        cMapUrl: assets + "cmaps/",
        cMapPacked: true,
        standardFontDataUrl: assets + "standard_fonts/",
        wasmUrl: assets + "wasm/",
        iccUrl: assets + "iccs/",
        enableXfa: false,
        maxImageSize: 64 * 1024 * 1024,
        canvasMaxAreaInBytes: 16 * 1024 * 1024,
      });
      const document = await task.promise;
      if (active) setState({ pdf: { document, annotationMode: pdfjs.AnnotationMode.DISABLE } });
    }

    void open().catch(() => {
      if (active) setState({ error: "Impossible d’ouvrir ce PDF. Vérifiez qu’il est lisible et sans mot de passe." });
    });
    return () => {
      active = false;
      void task?.destroy().catch(() => undefined);
    };
  }, [fileRequest]);

  return state;
}

export function useTabularPdfRegionPage(pdf: RegionPdf, pageNumber: number, canvas: RefObject<HTMLCanvasElement | null>) {
  const [state, setState] = useState<PageState | null>(null);

  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    let active = true;
    let task: RenderTask | undefined;

    async function paint(target: HTMLCanvasElement) {
      const source = await pdf.document.getPage(pageNumber);
      if (!active) return;
      // The default viewport already applies CropBox and /Rotate. It is also the coordinate system of the selection.
      const { width, height } = source.getViewport({ scale: 1 });
      if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) {
        throw new Error("Invalid PDF page size");
      }

      const fit = Math.min(780 / width, 640 / height);
      const scale = pdfCanvasScale({ width, height }, fit, window.devicePixelRatio);
      let viewport = source.getViewport({ scale });
      const pixels = pdfCanvasPixels(viewport.width, viewport.height);
      if (pixels.ratio < 1) viewport = source.getViewport({ scale: scale * pixels.ratio });
      target.width = pixels.width;
      target.height = pixels.height;
      task = source.render({ canvas: target, viewport, annotationMode: pdf.annotationMode });
      await task.promise;
      if (active) setState({ page: { source, width, height, displayWidth: width * fit } });
    }

    void paint(target).catch(() => {
      if (active) setState({ error: "Cette page du PDF n’a pas pu être affichée." });
    });
    return () => {
      active = false;
      task?.cancel();
    };
  }, [pdf, pageNumber, canvas]);

  return state;
}

export function TabularPdfRegionOriginal({
  canvas, box, page,
}: { canvas: RefObject<HTMLCanvasElement | null>; box: ReviewedDpgfZone["box"]; page: number }) {
  const crop = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const source = canvas.current;
    const target = crop.current;
    if (!source || !target) return;
    const x = box.x * source.width;
    const y = box.y * source.height;
    const width = box.width * source.width;
    const height = box.height * source.height;
    target.width = Math.max(1, Math.ceil(width));
    target.height = Math.max(1, Math.ceil(height));
    target.getContext("2d")?.drawImage(source, x, y, width, height, 0, 0, target.width, target.height);
  }, [canvas, crop, box]);

  return <canvas ref={crop} role="img" aria-label={`Extrait original du PDF, page ${page}`}
    className="block h-auto w-full rounded-control border border-border bg-white" />;
}
