import type { PDFDocumentProxy } from "pdfjs-dist";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PdfPagePreviews } from "./pdf-page-previews";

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

async function until(condition: () => boolean) {
  for (let i = 0; i < 80 && !condition(); i++) await frame();
  expect(condition()).toBe(true);
}

function fixture(holdLookup = false) {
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
  reader = new PdfPagePreviews(pdf as unknown as PDFDocumentProxy);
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
});
