import type { PDFPageProxy } from "pdfjs-dist";

import { pdfDetailCovers, type PdfDetail, type PdfDetailArea } from "./pdf-visible-detail";

function release(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

/** `area`: what its pixels cover at the scale they were drawn for (`drawnAt`); `scale`: the scale it is laid at now. */
type ShownTile = { canvas: HTMLCanvasElement; page: PDFPageProxy; drawnAt: number; area: PdfDetailArea; scale: number };

/**
 * The sharp tile of a magnified page (pdf-visible-detail.ts) on its canvases: with a second canvas, the next tile is
 * drawn hidden and shown once complete, the tile shown staying in place until then; with one, the tile shown goes first.
 * A tile follows the scale of its page (stretched, like the base canvas) until another replaces it, and goes with its
 * page.
 */
export class PdfDetailTiles {
  #shown: ShownTile | null = null;

  constructor(private readonly canvases: readonly HTMLCanvasElement[]) {
    for (const canvas of canvases) canvas.hidden = true;
  }

  /** Bytes of the tile shown. */
  get bytes() {
    const canvas = this.#shown?.canvas;
    return canvas ? canvas.width * canvas.height * 4 : 0;
  }

  /** Whether the tile shown already holds what `detail` would draw, on `page`: drawn at its scale, around what it shows. */
  covers(page: PDFPageProxy, detail: PdfDetail) {
    const shown = this.#shown;
    return shown?.page === page && shown.drawnAt === shown.scale && pdfDetailCovers({ scale: shown.drawnAt, area: shown.area }, detail);
  }

  /** The canvas the next tile is drawn on, hidden while it draws. */
  target(): HTMLCanvasElement {
    const free = this.canvases.find((canvas) => canvas !== this.#shown?.canvas);
    if (free) return free;
    this.clear();
    return this.canvases[0]!;
  }

  /** The tile drawn on `canvas` replaces the one shown, whose pixels are released. */
  show(canvas: HTMLCanvasElement, page: PDFPageProxy, detail: PdfDetail) {
    const previous = this.#shown?.canvas;
    canvas.hidden = false;
    if (previous && previous !== canvas) {
      previous.hidden = true;
      release(previous);
    }
    this.#shown = { canvas, page, drawnAt: detail.scale, area: detail.area, scale: detail.scale };
  }

  /**
   * The page shown at `scale`: the tile shown stays over its part of `page`, stretched to the new scale until another is
   * drawn, and goes for another page (or none).
   */
  follow(page: PDFPageProxy | null, scale: number) {
    const shown = this.#shown;
    if (!shown) return;
    if (shown.page !== page || !(scale > 0)) {
      this.clear();
      return;
    }
    if (shown.scale === scale) return;
    const ratio = scale / shown.drawnAt;
    Object.assign(shown.canvas.style, {
      left: `${shown.area.left * ratio}px`, top: `${shown.area.top * ratio}px`,
      width: `${shown.area.width * ratio}px`, height: `${shown.area.height * ratio}px`,
    });
    this.#shown = { ...shown, scale };
  }

  /** No tile shown, every canvas emptied. */
  clear() {
    this.#shown = null;
    for (const canvas of this.canvases) {
      canvas.hidden = true;
      release(canvas);
    }
  }
}
