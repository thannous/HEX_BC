import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import { pdfCanvasPixels, pdfCanvasScale } from "@/lib/takeoff/pdf-page-geometry";

const MIB = 1024 * 1024;
const READER_BUDGET = 128 * MIB;
const PREVIEW_PIXELS = 2 * 1024 * 1024;
const SETTLE_MS = 200;
const MAX_BACKGROUND = 3;

type Preview = { canvas: HTMLCanvasElement; scale: number };
type Job = { task?: RenderTask; reserved: number; cancelled: boolean };
type Request = { page: number; scale: number; visibleBytes: number };

function release(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 0;
}

/** One visible render has priority. Only a settled viewport can schedule its neighbours. */
export class PdfPagePreviews {
  private cache = new Map<number, Preview>();
  private jobs = new Set<Job>();
  private request: Request | null = null;
  private generation = 0;
  private frame = 0;
  private disposed = false;

  constructor(private readonly pdf: PDFDocumentProxy) {
    document.addEventListener("visibilitychange", this.visibilityChanged);
  }

  private visibilityChanged = () => {
    this.stop();
    if (!document.hidden && this.request) this.start(this.request);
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

  take(page: number, scale: number): HTMLCanvasElement | null {
    const preview = this.cache.get(page);
    if (!preview || preview.scale !== scale) return null;
    this.cache.delete(page);
    return preview.canvas;
  }

  resume(page: number, scale: number, visibleBytes: number) {
    if (this.disposed) return;
    this.pause();
    this.request = { page, scale, visibleBytes };
    if (!document.hidden) this.start(this.request);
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
      if (this.bytesUsed(visibleBytes) <= READER_BUDGET) break;
      release(preview.canvas);
      this.cache.delete(page);
    }
  }

  private start(request: Request) {
    const generation = this.generation;
    const neighbours = [1, -1, 2, -2, 3, -3].map(offset => request.page + offset)
      .filter(page => page >= 1 && page <= this.pdf.numPages);
    for (const [page, preview] of this.cache) {
      if (!neighbours.includes(page) || preview.scale !== request.scale) {
        release(preview.canvas);
        this.cache.delete(page);
      }
    }
    this.trim(request.visibleBytes);
    const queue = neighbours.filter(page => !this.cache.has(page));
    if (!queue.length || request.visibleBytes >= READER_BUDGET) return;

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
      const size = page.getViewport({ scale: 1 });
      const scale = Math.min(pdfCanvasScale(size, request.scale, 1),
        Math.sqrt(PREVIEW_PIXELS / (size.width * size.height)));
      if (!(scale > 0)) return 0;
      const wanted = page.getViewport({ scale });
      const pixels = pdfCanvasPixels(wanted.width, wanted.height);
      const bytes = 4 * pixels.width * pixels.height;
      if (this.bytesUsed(request.visibleBytes) + 2 * bytes > READER_BUDGET) return 0;
      job.reserved = bytes * 2;
      canvas = document.createElement("canvas");
      canvas.width = pixels.width;
      canvas.height = pixels.height;
      const viewport = pixels.ratio < 1 ? page.getViewport({ scale: scale * pixels.ratio }) : wanted;
      job.task = page.render({ canvas, viewport });
      await job.task.promise;
      if (generation !== this.generation || job.cancelled) return 0;
      this.cache.set(number, { canvas, scale: request.scale });
      canvas = undefined;
      return pixels.width * pixels.height;
    } catch {
      // Navigation, unsupported page content or a denied allocation must never affect the foreground.
      return 0;
    } finally {
      if (canvas) release(canvas);
      // A cancelled render or a pending getPage keeps its slot until PDF.js actually settles it.
      this.jobs.delete(job);
      // PDF.js defers cleanup when the foreground is still using this page's operator list.
      page?.cleanup?.();
    }
  }
}
