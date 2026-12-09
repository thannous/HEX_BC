import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { isTouchDevice, pdfCanvasPixels, pdfCanvasScale, type PdfPageSize } from "@/lib/takeoff/pdf-page-geometry";

const MIB = 1024 * 1024;
const PREVIEW_PIXELS = 2 * 1024 * 1024;
const SETTLE_MS = 200;
const MAX_BACKGROUND = 3;

/** How far the previews reach around the page shown, and the reader's memory they share with its visible canvases. */
export type PdfPreviewLimits = { neighbours: readonly number[]; budget: number };
const POINTED: PdfPreviewLimits = { neighbours: [1, -1, 2, -2, 3, -3], budget: 128 * MIB };
/** A touch device holds less memory: the next and previous pages only, in a quarter of the budget. */
const TOUCHED: PdfPreviewLimits = { neighbours: [1, -1], budget: 32 * MIB };
export const pdfPreviewLimits = (): PdfPreviewLimits => (isTouchDevice() ? TOUCHED : POINTED);

/** The screen scale a page is shown at when turned to: one for every page, or one for a page of each size. */
export type PdfPreviewScale = number | ((size: PdfPageSize) => number);

type Preview = { canvas: HTMLCanvasElement; size: PdfPageSize };
type Job = { task?: RenderTask; reserved: number; cancelled: boolean };
type Request = { page: number; scaleFor: (size: PdfPageSize) => number; visibleBytes: number };

function release(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 0;
}

/**
 * A page's preview for a turn that shows it at `shownScale`: never sharper than the page shown at one pixel per CSS pixel,
 * nor larger than PREVIEW_PIXELS. Two scales past that ceiling give the same pixels.
 */
function previewOf(size: PdfPageSize, shownScale: number) {
  const scale = Math.min(pdfCanvasScale(size, shownScale, 1), Math.sqrt(PREVIEW_PIXELS / (size.width * size.height)));
  return scale > 0 ? { scale, pixels: pdfCanvasPixels(size.width * scale, size.height * scale) } : null;
}

/** Whether a preview drawn is the one a turn shown at `shownScale` would draw: the same pixels. */
function fits({ canvas, size }: Preview, shownScale: number) {
  const wanted = previewOf(size, shownScale);
  return wanted !== null && wanted.pixels.width === canvas.width && wanted.pixels.height === canvas.height;
}

/**
 * The pages around the one shown, drawn ahead so that a page turned shows at once. One visible render has priority. Only
 * a settled viewport can schedule its neighbours, and none while the member moves the plan (`hold`). Each neighbour is
 * drawn once, at the scale a page turn shows it at, never again for a zoom or a pan of the page shown.
 */
export class PdfPagePreviews {
  private cache = new Map<number, Preview>();
  private jobs = new Set<Job>();
  private request: Request | null = null;
  private generation = 0;
  private frame = 0;
  private disposed = false;
  private held = false;
  /** The page shown, or being shown: its operator list is the foreground's, never cleaned up from here. */
  private shownPage: number | null = null;

  constructor(private readonly pdf: PDFDocumentProxy, private readonly limits: PdfPreviewLimits = pdfPreviewLimits()) {
    document.addEventListener("visibilitychange", this.visibilityChanged);
  }

  private visibilityChanged = () => {
    this.stop();
    if (!document.hidden && !this.held && this.request) this.start(this.request);
  };

  private stop() {
    this.generation++;
    cancelAnimationFrame(this.frame);
    for (const job of this.jobs) job.task?.cancel();
  }

  pause(visibleBytes?: number) {
    this.request = null;
    this.stop();
    if (visibleBytes !== undefined) this.trim(visibleBytes);
  }

  /** While held (a gesture under way), nothing is drawn and what was drawing stops; released, the last request resumes. */
  hold(held: boolean) {
    if (this.held === held) return;
    this.held = held;
    this.stop();
    if (!held && !this.disposed && !document.hidden && this.request) this.start(this.request);
  }

  /** The page the reader shows or is about to show. */
  showing(page: number | null) {
    this.shownPage = page;
  }

  take(page: number, scale: number): HTMLCanvasElement | null {
    const preview = this.cache.get(page);
    if (!preview || !fits(preview, scale)) return null;
    this.cache.delete(page);
    return preview.canvas;
  }

  resume(page: number, scale: PdfPreviewScale, visibleBytes: number) {
    if (this.disposed) return;
    this.pause();
    this.request = { page, scaleFor: typeof scale === "number" ? () => scale : scale, visibleBytes };
    if (!document.hidden && !this.held) this.start(this.request);
  }

  dispose() {
    this.disposed = true;
    this.pause();
    document.removeEventListener("visibilitychange", this.visibilityChanged);
    for (const preview of this.cache.values()) release(preview.canvas);
    this.cache.clear();
  }

  private bytesUsed(visibleBytes: number) {
    let bytes = visibleBytes;
    for (const { canvas } of this.cache.values()) bytes += canvas.width * canvas.height * 4;
    for (const job of this.jobs) bytes += job.reserved;
    return bytes;
  }

  private trim(visibleBytes: number) {
    // Drop the oldest prepared images first, retaining active reservations until cancellation settles.
    for (const [page, preview] of this.cache) {
      if (this.bytesUsed(visibleBytes) <= this.limits.budget) break;
      release(preview.canvas);
      this.cache.delete(page);
    }
  }

  private start(request: Request) {
    const generation = this.generation;
    const neighbours = this.limits.neighbours.map(offset => request.page + offset)
      .filter(page => page >= 1 && page <= this.pdf.numPages);
    // A preview stays while its page is a neighbour and a turn would still draw it with the same pixels.
    for (const [page, preview] of this.cache) {
      if (!neighbours.includes(page) || !fits(preview, request.scaleFor(preview.size))) {
        release(preview.canvas);
        this.cache.delete(page);
      }
    }
    this.trim(request.visibleBytes);
    const queue = neighbours.filter(page => !this.cache.has(page));
    if (!queue.length || request.visibleBytes >= this.limits.budget) return;

    let firstFrame: number | undefined;
    let previousFrame: number | undefined;
    const idleIntervals: number[] = [];
    let baseline = 0;
    let background = 1;
    let waveInFlight = false;
    let slow = false;
    let sampleCount = 0;
    let previousRate = 0;
    let allowIncrease = true;

    const frame = (now: number) => {
      if (generation !== this.generation) return;
      firstFrame ??= now;
      const interval = previousFrame === undefined ? 0 : now - previousFrame;
      previousFrame = now;
      if (now - firstFrame < SETTLE_MS || idleIntervals.length === 0) {
        // Learn this tab's natural cadence, including on low-power and high-refresh displays.
        if (interval > 0) idleIntervals.push(interval);
      } else if (!baseline) {
        idleIntervals.sort((a, b) => a - b);
        baseline = idleIntervals[Math.floor(idleIntervals.length / 2)]!;
      } else if (waveInFlight && interval > 0) {
        sampleCount++;
        if (interval > 1.8 * baseline) {
          slow = true;
          allowIncrease = false;
          // Stop surplus work immediately. The next wave continues with one neighbour.
          for (const job of [...this.jobs].slice(1)) {
            job.cancelled = true;
            job.task?.cancel();
          }
        }
      } else if (!waveInFlight && this.jobs.size === 0 && queue.length) {
        const pages = queue.splice(0, background);
        waveInFlight = true;
        slow = false;
        sampleCount = 0;
        const started = performance.now();
        void Promise.all(pages.map(page => this.render(page, request, generation))).then(pixels => {
          if (generation !== this.generation) return;
          const rate = pixels.reduce((sum, count) => sum + count, 0) / Math.max(1, performance.now() - started);
          if (slow) background = 1;
          else if (previousRate && rate < previousRate * 1.1) {
            background = Math.max(1, background - 1);
            allowIncrease = false;
          } else if (allowIncrease && sampleCount && rate > 0) {
            background = Math.min(MAX_BACKGROUND, background + 1);
          }
          previousRate = rate;
          waveInFlight = false;
        });
      }
      if (queue.length || waveInFlight) this.frame = requestAnimationFrame(frame);
    };
    this.frame = requestAnimationFrame(frame);
  }

  private async render(number: number, request: Request, generation: number): Promise<number> {
    const job: Job = { reserved: 0, cancelled: false };
    this.jobs.add(job);
    let canvas: HTMLCanvasElement | undefined;
    let page: PDFPageProxy | undefined;
    try {
      page = await this.pdf.getPage(number);
      if (generation !== this.generation || job.cancelled) return 0;
      const unit = page.getViewport({ scale: 1 });
      const size = { width: unit.width, height: unit.height };
      const planned = previewOf(size, request.scaleFor(size));
      if (!planned) return 0;
      const { scale, pixels } = planned;
      const bytes = 4 * pixels.width * pixels.height;
      if (this.bytesUsed(request.visibleBytes) + 2 * bytes > this.limits.budget) return 0;
      job.reserved = bytes * 2;
      canvas = document.createElement("canvas");
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      const viewport = page.getViewport({ scale: pixels.ratio < 1 ? scale * pixels.ratio : scale });
      job.task = page.render({ canvas, viewport });
      await job.task.promise;
      if (generation !== this.generation || job.cancelled) return 0;
      this.cache.set(number, { canvas, size });
      canvas = undefined;
      return pixels.width * pixels.height;
    } catch {
      // Navigation, unsupported page content or a denied allocation must never affect the foreground.
      return 0;
    } finally {
      if (canvas) release(canvas);
      // A cancelled render or a pending getPage keeps its slot until PDF.js actually settles it.
      this.jobs.delete(job);
      // PDF.js defers cleanup when the foreground is still using this page's operator list; the page shown, or turned to
      // meanwhile, keeps it (its next render would parse the page again).
      if (number !== this.shownPage) page?.cleanup?.();
    }
  }
}
