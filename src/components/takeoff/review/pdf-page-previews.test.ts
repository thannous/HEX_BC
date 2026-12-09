import type { PDFDocumentProxy } from "pdfjs-dist";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfPagePreviews, pdfPreviewLimits, type PdfPreviewLimits } from "./pdf-page-previews";

let now = 0;
let callbacks = new Map<number, FrameRequestCallback>();
let frameId = 0;
let reader: PdfPagePreviews;

beforeEach(() => {
  now = frameId = 0;
  callbacks = new Map();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    callbacks.set(++frameId, cb);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
});

afterEach(() => {
  reader.dispose();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function frame(ms = 16) {
  now += ms;
  const next = [...callbacks.values()];
  callbacks.clear();
  for (const cb of next) cb(now);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

/** Lets every render asked so far finish, frame after frame, until no neighbour is left to draw. */
async function drain(renders: { finish: () => void }[]) {
  for (let i = 0; i < 200 && callbacks.size > 0; i++) {
    renders.forEach(r => r.finish());
    await frame();
  }
  expect(callbacks.size).toBe(0);
}

async function until(condition: () => boolean) {
  for (let i = 0; i < 80 && !condition(); i++) await frame();
  expect(condition()).toBe(true);
}

function fixture(holdLookup = false, limits?: PdfPreviewLimits) {
  const renders: { page: number; canvas: HTMLCanvasElement; finish: () => void; cancel: ReturnType<typeof vi.fn> }[] = [];
  const lookups: { page: number; finish: () => void }[] = [];
  const cleaned: number[] = [];
  const pdf = { numPages: 12, getPage: async (page: number) => {
    const lookup = Promise.withResolvers<void>();
    lookups.push({ page, finish: lookup.resolve });
    if (holdLookup) await lookup.promise;
    return {
      cleanup: () => cleaned.push(page),
      getViewport: ({ scale }: { scale: number }) => ({ width: 1024 * scale, height: 1024 * scale }),
      render: ({ canvas }: { canvas: HTMLCanvasElement }) => {
        const render = Promise.withResolvers<void>();
        const cancel = vi.fn();
        renders.push({ page, canvas, finish: render.resolve, cancel });
        return { promise: render.promise, cancel };
      },
    };
  }};
  reader = new PdfPagePreviews(pdf as unknown as PDFDocumentProxy, limits);
  return { renders, lookups, cleaned };
}

describe("neighbouring PDF previews", () => {
  it("renders one neighbour initially, then waves of two and three on healthy, faster frames", async () => {
    const { renders } = fixture();
    reader.resume(6, 1, 0);
    await until(() => renders.length > 0);
    expect(renders.map(r => r.page)).toEqual([7]);
    await frame();
    renders[0]!.finish();
    await until(() => renders.length > 1);
    expect(renders.map(r => r.page)).toEqual([7, 5, 8]);
    expect(reader.take(7, 2)).toBeNull();
    expect(reader.take(7, 1)).toBe(renders[0]!.canvas);
    expect(reader.take(7, 1)).toBeNull();
    await frame();
    renders.slice(1).forEach(r => r.finish());
    await until(() => renders.length > 3);
    expect(renders.slice(3).map(r => r.page)).toEqual([4, 9, 3]);
    // The device misses several of its normal frame intervals during this wave.
    await frame(80);
    expect(renders.slice(3).map(r => r.cancel.mock.calls.length)).toEqual([0, 1, 1]);
    renders.slice(3).forEach(r => r.finish());
    await until(() => callbacks.size === 0);
    expect(reader.take(4, 1)).toBe(renders[3]!.canvas);
    expect(reader.take(9, 1)).toBeNull();
  });

  it("holds the slot of an obsolete page lookup until PDF.js settles it", async () => {
    const { lookups, renders, cleaned } = fixture(true);
    reader.resume(1, 1, 0);
    await until(() => lookups.length === 1);
    reader.pause();
    reader.resume(6, 1, 0);
    // Cross the normal admission point with a lookup still pending from the old viewport.
    const started = now;
    await until(() => now - started > 400);
    expect(lookups.map(l => l.page)).toEqual([2]);
    lookups[0]!.finish();
    await until(() => lookups.length > 1);
    expect(lookups[1]!.page).toBe(7);
    expect(cleaned).toEqual([2]);
    lookups[1]!.finish();
    await until(() => renders.length === 1);
    expect(renders[0]!.page).toBe(7);
  });

  it("releases a cached bitmap to reserve the foreground and skips previews beyond the budget", async () => {
    const { lookups, renders } = fixture();
    reader.resume(1, 1, 0);
    await until(() => renders.length === 1);
    renders[0]!.finish();
    await until(() => renders.length > 1);
    const mib = 1024 * 1024;
    reader.pause(126 * mib);
    expect(renders[0]!.canvas.width).toBe(0);
    expect(reader.take(2, 1)).toBeNull();
    // Cancelled tasks retain their reservation until their promise settles.
    renders.slice(1).forEach(r => r.finish());
    const previous = renders.length;
    reader.resume(1, 1, 122 * mib);
    await until(() => callbacks.size === 0);
    expect(lookups.at(-1)?.page).toBe(4);
    expect(renders).toHaveLength(previous);
  });

  it("cancels work on hiding the tab and ignores a late render before resuming the same viewport", async () => {
    const { renders } = fixture();
    reader.resume(1, 1, 0);
    await until(() => renders.length === 1);
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(renders[0]!.cancel).toHaveBeenCalledOnce();
    renders[0]!.finish();
    await frame();
    expect(reader.take(2, 1)).toBeNull();
    expect(callbacks.size).toBe(0);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    document.dispatchEvent(new Event("visibilitychange"));
    await until(() => renders.length > 1);
    expect(renders[1]!.page).toBe(2);
  });

  // Measured on a fictional A0 (pdf-bench, 2026-12-09): each zoom of the page shown drew its six neighbours again at the
  // new scale, 1.4 s each, while a page turn shows the next page fitted.
  it("draws each neighbour once, at the scale a page turn shows it, whatever the zoom of the page shown", async () => {
    const { renders } = fixture();
    let fitted = 0.5;
    const turn = () => fitted;
    reader.resume(6, turn, 0);
    await until(() => renders.length === 1);
    await drain(renders);
    const drawn = renders.length;
    expect(drawn).toBe(6);
    // The page shown zoomed in, twice: the neighbours drawn stay, and nothing is drawn again.
    reader.pause(8 * 1024 * 1024);
    reader.resume(6, turn, 8 * 1024 * 1024);
    await frame(400);
    reader.resume(6, turn, 16 * 1024 * 1024);
    await drain(renders);
    expect(renders).toHaveLength(drawn);
    expect(reader.take(7, 0.5)).toBe(renders[0]!.canvas);
    // The frame resized: a turn would show the pages at another scale, so those drawn go and are drawn again.
    fitted = 0.4;
    reader.resume(6, turn, 0);
    await until(() => renders.length > drawn);
    expect(renders.at(-1)!.page).toBe(7);
  });

  // Re-check of the plan viewer's branch (2026-12-09): one more zoom of the toolbar drew a neighbour again, at the same
  // pixels, when a turn's scale already gave more than the preview's ceiling.
  it("keeps a neighbour, and hands it to a turn, while another scale still gives it the same pixels", async () => {
    const { renders } = fixture();
    let turnScale = 2;
    const turn = () => turnScale;
    reader.resume(6, turn, 0);
    await until(() => renders.length === 1);
    await drain(renders);
    const drawn = renders.length;
    // A page of 1024 points at 2 or 3 pixels per point: both past the preview's 2 MP, drawn at 1448 pixels a side.
    expect([renders[0]!.canvas.width, renders[0]!.canvas.height]).toEqual([1448, 1448]);
    turnScale = 3;
    reader.resume(6, turn, 0);
    await frame(400);
    await drain(renders);
    expect(renders).toHaveLength(drawn);
    expect(reader.take(7, 3)).toBe(renders[0]!.canvas);
    // Under the ceiling, another scale gives other pixels: the preview drawn does not stand for it.
    expect(reader.take(5, 1)).toBeNull();
  });

  it("draws nothing while the member moves the plan, and goes on when they let go", async () => {
    const { renders } = fixture();
    reader.resume(6, 1, 0);
    await until(() => renders.length === 1);
    reader.hold(true);
    expect(renders[0]!.cancel).toHaveBeenCalledOnce();
    renders[0]!.finish();
    reader.resume(6, 1, 0);
    await frame(400);
    await frame();
    expect(renders).toHaveLength(1);
    reader.hold(false);
    await until(() => renders.length > 1);
    expect(renders[1]!.page).toBe(7);
  });

  it("never cleans up what pdf.js parsed of the page shown or about to be", async () => {
    const { renders, cleaned } = fixture();
    reader.resume(6, 1, 0);
    await until(() => renders.length === 1);
    // The member turns to page 7 while its preview draws.
    reader.showing(7);
    renders[0]!.finish();
    await until(() => renders.length > 1);
    expect(cleaned).not.toContain(7);
    renders.slice(1).forEach(r => r.finish());
    await until(() => cleaned.length >= renders.length - 1);
    expect(cleaned).toEqual(expect.arrayContaining(renders.slice(1).map(r => r.page)));
  });

  it("on a touch device, draws the next and previous pages only, within a quarter of the budget", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query === "(any-pointer: coarse)" }));
    const limits = pdfPreviewLimits();
    expect(limits).toEqual({ neighbours: [1, -1], budget: 32 * 1024 * 1024 });
    const { renders } = fixture(false, limits);
    reader.resume(6, 1, 0);
    await until(() => renders.length === 1);
    renders[0]!.finish();
    await until(() => renders.length > 1);
    renders.slice(1).forEach(r => r.finish());
    await until(() => callbacks.size === 0);
    expect(renders.map(r => r.page)).toEqual([7, 5]);
    // A page shown of 28 MiB leaves no room for another preview of 4 MiB and its reservation.
    reader.pause();
    reader.take(7, 1);
    reader.resume(6, 1, 28 * 1024 * 1024);
    await until(() => callbacks.size === 0);
    expect(renders).toHaveLength(2);
  });
});
