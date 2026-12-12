import type { PDFPageProxy } from "pdfjs-dist";

import { pdfDetailCovers, type PdfDetail, type PdfDetailArea } from "./pdf-visible-detail";

function release(canvas: HTMLCanvasElement) {
  canvas.width = 0;
  canvas.height = 0;
}

/** `area`: what its pixels cover at the scale they were drawn for (`drawnAt`); `scale`: the scale it is laid at now. */
type ShownTile = { canvas: HTMLCanvasElement; page: PDFPageProxy; drawnAt: number; density: number; area: PdfDetailArea; scale: number };

/**
 * The sharp tile of a magnified page (pdf-visible-detail.ts) on its canvases: with a second canvas, the next tile is
 * drawn hidden and shown once complete, the tile shown staying in place until then; with one, the tile shown goes first.
 * A tile follows the scale of its page (stretched, like the base canvas) until another replaces it, and goes with its
 * page.
 */
export class PdfDetailTiles {
  #shown: ShownTile | null = null;

  #previous: ShownTile | null = null;

  constructor(private readonly canvases: readonly HTMLCanvasElement[], private readonly keepPrevious: boolean) {
    for (const canvas of canvases) canvas.hidden = true;
  }

  /** Charge the backing stores of both finished tiles against the preview budget. */
  get bytes() {
    const bytes = (tile: ShownTile | null) => tile ? tile.canvas.width * tile.canvas.height * 4 : 0;
    return bytes(this.#shown) + bytes(this.#previous);
  }

  /** Revisit a still-sharp area before the render debounce. Swap the actual
   * canvases, without a bitmap copy or another render of this document. */
  restore(page: PDFPageProxy, detail: PdfDetail) {
    const fits = (tile: ShownTile) => tile.page === page && tile.drawnAt === tile.scale
      && tile.density + 1e-9 >= detail.density && pdfDetailCovers(tile, detail);
    const shown = this.#shown;
    if (shown && fits(shown)) return true;
    const saved = this.#previous;
    if (!shown || !saved || !fits(saved)) return false;
    shown.canvas.hidden = true;
    saved.canvas.hidden = false;
    this.#shown = saved;
    this.#previous = shown;
    return true;
  }

  /** The canvas the next tile is drawn on, hidden while it draws. */
  target(): HTMLCanvasElement {
    const free = this.canvases.find((canvas) => canvas !== this.#shown?.canvas);
    if (free) {
      this.#previous = null;
      return free;
    }
    this.clear();
    return this.canvases[0]!;
  }

  /** Keep a single previous area on the same page and scale until the next render needs the spare. */
  show(canvas: HTMLCanvasElement, page: PDFPageProxy, detail: PdfDetail) {
    const previous = this.#shown;
    canvas.hidden = false;
    if (previous && previous.canvas !== canvas) {
      previous.canvas.hidden = true;
      if (this.keepPrevious && previous.page === page && previous.drawnAt === detail.scale) this.#previous = previous;
      else release(previous.canvas);
    }
    this.#shown = { canvas, page, drawnAt: detail.scale, density: detail.density, area: detail.area, scale: detail.scale };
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
    // Do not retain an extra backing store during a full-page scale change.
    if (this.#previous) {
      release(this.#previous.canvas);
      this.#previous = null;
    }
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
    this.#previous = null;
    for (const canvas of this.canvases) {
      canvas.hidden = true;
      release(canvas);
    }
  }
}
