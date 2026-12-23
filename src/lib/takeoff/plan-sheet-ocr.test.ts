import type { PDFPageProxy } from "pdfjs-dist";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { openPlanPartReader, planSheetParts, readPlanSheetImage } from "@/lib/imports/pdf-zone-reader-ocr";
import { joinParts, readSheetOcr, readSheetText } from "./plan-sheet-ocr";

vi.mock("@/lib/imports/pdf-zone-reader-ocr", () => ({ readPlanSheetImage: vi.fn(), planSheetParts: vi.fn(() => []), openPlanPartReader: vi.fn() }));
const worker = vi.mocked(readPlanSheetImage);
const page = (pageNumber = 1, rotate = 0, left = 0) => ({
  pageNumber, rotate, userUnit: 1, view: [left, 0, 100 + left, 80],
  getViewport: () => ({ width: 100, height: 80 }),
}) as unknown as PDFPageProxy;
const image = { width: 300, height: 240, zoom: 3, tokens: [] };
const fresh = () => new AbortController().signal;

beforeEach(() => { worker.mockReset().mockResolvedValue(image); });

describe("shared local sheet OCR", () => {
  it("only joins a reopened PDF on matching bytes, sheet, rotation and crop", async () => {
    const hash = vi.fn(async () => "1".repeat(64));
    await readSheetOcr(page(), fresh(), hash);
    await readSheetOcr(page(), fresh(), async () => "1".repeat(64));
    expect(worker).toHaveBeenCalledOnce();
    await readSheetOcr(page(2), fresh(), hash);
    await readSheetOcr(page(1, 180), fresh(), hash);
    await readSheetOcr(page(1, 0, 5), fresh(), hash);
    await readSheetOcr(page(), fresh(), async () => "2".repeat(64));
    expect(worker).toHaveBeenCalledTimes(5);
    expect(hash).toHaveBeenCalledOnce();
  });

  it("falls back to the exact page instance when the hash is absent, invalid or unavailable", async () => {
    const sheet = page();
    await readSheetOcr(sheet, fresh());
    await readSheetOcr(sheet, fresh(), async () => "");
    expect(worker).toHaveBeenCalledOnce();
    for (const hash of ["plan.pdf", "z".repeat(64), "0".repeat(63), "0".repeat(65)]) {
      await readSheetOcr(page(), fresh(), async () => hash);
      await readSheetOcr(page(), fresh(), async () => hash);
    }
    const retry = vi.fn<() => Promise<string>>().mockRejectedValueOnce(Error("offline")).mockResolvedValue("3".repeat(64));
    await readSheetOcr(page(), fresh(), retry);
    await readSheetOcr(page(), fresh(), retry);
    await readSheetOcr(page(), fresh(), async () => "3".repeat(64));
    expect(retry).toHaveBeenCalledTimes(2);
    expect(worker).toHaveBeenCalledTimes(11);
  });

  it("keeps the four most recently consulted results and evicts the fifth", async () => {
    const sheets = [page(1), page(2), page(3), page(4), page(5)];
    for (const i of [0, 1, 2, 3, 0, 4, 0]) await readSheetOcr(sheets[i], fresh());
    expect(worker).toHaveBeenCalledTimes(5);
    await readSheetOcr(sheets[1], fresh());
    expect(worker).toHaveBeenCalledTimes(6);
  });

  it("does not start OCR when the only user cancels during hashing", async () => {
    const hashing = Promise.withResolvers<string>();
    const controller = new AbortController();
    const read = readSheetOcr(page(), controller.signal, () => hashing.promise);
    await Promise.resolve();
    controller.abort();
    await expect(read).rejects.toMatchObject({ name: "AbortError" });
    hashing.resolve("4".repeat(64));
    await hashing.promise;
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(worker).not.toHaveBeenCalled();
  });

  it("keeps the worker running for the other reader when the first leaves", async () => {
    const controller = new AbortController();
    const response = Promise.withResolvers<typeof image>();
    worker.mockReturnValueOnce(response.promise);
    const first = readSheetOcr(page(), controller.signal, async () => "5".repeat(64));
    const other = readSheetOcr(page(), fresh(), async () => "5".repeat(64));
    await vi.waitFor(() => expect(worker).toHaveBeenCalledOnce());
    controller.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(worker.mock.calls[0][1].aborted).toBe(false);
    response.resolve(image);
    await expect(other).resolves.toEqual(image);
    expect(worker).toHaveBeenCalledOnce();
  });

  it("stops the worker when the last user leaves and ignores a late reply even during retry", async () => {
    const sheet = page();
    const a = new AbortController(), b = new AbortController();
    const late = Promise.withResolvers<typeof image>();
    worker.mockReturnValueOnce(late.promise);
    const first = readSheetOcr(sheet, a.signal);
    const last = readSheetOcr(sheet, b.signal);
    await vi.waitFor(() => expect(worker).toHaveBeenCalledOnce());
    a.abort();
    b.abort();
    const retry = readSheetOcr(sheet, fresh());
    expect(worker.mock.calls[0][1].aborted).toBe(true);
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    await expect(last).rejects.toMatchObject({ name: "AbortError" });
    late.resolve({ ...image, zoom: 1 });
    await expect(retry).resolves.toEqual(image);
    await expect(readSheetOcr(sheet, fresh())).resolves.toEqual(image);
    expect(worker).toHaveBeenCalledTimes(2);
  });

  it("never caches a worker failure or serves a cached answer to a cancelled reader", async () => {
    const sheet = page();
    worker.mockRejectedValueOnce(Error("lecture"));
    await expect(readSheetOcr(sheet, fresh())).rejects.toThrow("lecture");
    await expect(readSheetOcr(sheet, fresh())).resolves.toEqual(image);
    await expect(readSheetOcr(sheet, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(worker).toHaveBeenCalledTimes(2);
  });
});

describe("a large sheet read part by part", () => {
  // Four parts in a row, 100 points wide.
  const parts = [0, 100, 200, 300].map((left) => ({ left, top: 0, right: left + 100, bottom: 80 }));
  const word = (str: string, x: number) => ({ str, x, y: 40, w: 20, h: 10, confidence: 0.95 });
  const read = vi.fn(async ({ left }: { left: number }) => [word(`mot ${left}`, left + 10)]);
  const readParts = () => read.mock.calls.map(([{ left }]) => left);
  const close = vi.fn();
  const opened = vi.mocked(openPlanPartReader);
  let sheets = 0;
  const digest = () => { const hash = String(++sheets).padStart(64, "a"); return async () => hash; };

  beforeEach(() => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 4 });
    vi.mocked(planSheetParts).mockReturnValue(parts);
    read.mockClear();
    close.mockReset();
    opened.mockReset().mockImplementation((_, signal) => {
      signal.addEventListener("abort", close);
      return { read: async (part) => { signal.throwIfAborted(); return read(part); }, close };
    });
  });
  afterEach(() => {
    vi.mocked(planSheetParts).mockReturnValue([]);
    vi.unstubAllGlobals();
  });

  it("starts where the member looks, follows them, and tells what is read after each part", async () => {
    const looks = [{ x: 260, y: 40 }, { x: 260, y: 40 }, { x: 40, y: 40 }, null];
    const shares: number[] = [];
    const text = await readSheetText(page(), fresh(), digest(), { near: () => looks.shift() ?? null, onRead: ({ share, tokens }) => {
      expect(tokens).toHaveLength(4 * share);
      shares.push(share);
    } });
    expect(readParts()).toEqual([200, 300, 0, 100]);
    expect(shares).toEqual([0.25, 0.5, 0.75]);
    expect(text).toMatchObject({ width: 100, height: 80, zoom: 1, share: 1 });
    expect(text.tokens.map(({ str }) => str).sort()).toEqual(["mot 0", "mot 100", "mot 200", "mot 300"]);
    expect(opened).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(worker).not.toHaveBeenCalled();
  });

  it("stopped then asked again, reads only the parts left; read whole, answers at once", async () => {
    const hash = digest();
    const controller = new AbortController();
    await expect(readSheetText(page(), controller.signal, hash, { onRead: ({ share }) => { if (share === 0.5) controller.abort(); } }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(close).toHaveBeenCalled();
    const shares: number[] = [];
    await expect(readSheetText(page(), fresh(), hash, { onRead: ({ share }) => shares.push(share) })).resolves.toMatchObject({ share: 1 });
    expect(shares).toEqual([0.5, 0.75]);
    expect(readParts()).toEqual([0, 100, 200, 300]);
    await expect(readSheetText(page(), fresh(), hash)).resolves.toMatchObject({ share: 1 });
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("keeps the parts read when another fails, and closes the reader", async () => {
    const hash = digest();
    read.mockResolvedValueOnce([word("VANNE", 10)]).mockRejectedValueOnce(Error("lecture"));
    await expect(readSheetText(page(), fresh(), hash)).rejects.toThrow("lecture");
    expect(close).toHaveBeenCalled();
    const text = await readSheetText(page(), fresh(), hash);
    expect(read).toHaveBeenCalledTimes(5);
    expect(text.tokens.map(({ str }) => str)).toContain("VANNE");
  });

  it("keeps the number of a word when more parts are read, whatever their order", async () => {
    const numbers: Array<Array<number | undefined>> = [];
    const known = ({ tokens }: { tokens: Array<{ id?: number; str: string }> }) => numbers.push(["mot 200", "mot 0"].map((str) => tokens.find((word) => word.str === str)?.id));
    read.mockImplementationOnce(async () => [word("mot 200", 210)]).mockImplementationOnce(async () => [word("GRAND TITRE", 110), word("mot 100", 140)]);
    const looks = [{ x: 250, y: 40 }, { x: 150, y: 40 }];
    known(await readSheetText(page(), fresh(), digest(), { near: () => looks.shift() ?? null, onRead: known }));
    expect(new Set(numbers.map(([first]) => first)).size).toBe(1);
    expect(numbers.at(-1)).toEqual([expect.any(Number), expect.any(Number)]);
    expect(numbers.at(-1)![0]).not.toBe(numbers.at(-1)![1]);
  });

  it("closes the other reader when one of two fails", async () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 12 });
    const hash = digest();
    read.mockImplementationOnce(() => new Promise(() => undefined)).mockRejectedValueOnce(Error("mémoire"));
    await expect(readSheetText(page(), fresh(), hash)).rejects.toThrow("mémoire");
    expect(opened).toHaveBeenCalledTimes(2);
    expect(opened.mock.calls.every(([, signal]) => signal.aborted)).toBe(true);
    await expect(readSheetText(page(), fresh(), hash)).resolves.toMatchObject({ share: 1 });
  });

  it("reads two parts at once on a computer with cores and memory to spare, each part once", async () => {
    vi.stubGlobal("navigator", { hardwareConcurrency: 12, deviceMemory: 8 });
    const text = await readSheetText(page(), fresh(), digest());
    expect(opened).toHaveBeenCalledTimes(2);
    expect(readParts().sort((a, b) => a - b)).toEqual([0, 100, 200, 300]);
    expect(text.tokens).toHaveLength(4);
    vi.stubGlobal("navigator", { hardwareConcurrency: 12, deviceMemory: 4 });
    await readSheetText(page(), fresh(), digest());
    expect(opened).toHaveBeenCalledTimes(3);
  });

  it("reads a small sheet in one image, shared with the scales", async () => {
    vi.mocked(planSheetParts).mockReturnValue([]);
    const hash = digest();
    await expect(readSheetText(page(), fresh(), hash)).resolves.toEqual({ ...image, share: 1 });
    await readSheetOcr(page(), fresh(), hash);
    expect(worker).toHaveBeenCalledOnce();
    expect(opened).not.toHaveBeenCalled();
  });
});

describe("joinParts", () => {
  const word = (str: string, x: number, w: number, clipped = false) => ({ str, x, y: 40, w, h: 10, confidence: 0.95, clipped });
  const texts = (...parts: Array<ReturnType<typeof word>[]>) => joinParts(parts).map(({ str }) => str).sort();

  it("keeps the whole reading of a word cut in the other part, and the longer of two", () => {
    expect(texts([word("ROBIN", 70, 30, true)], [word("ROBINET", 70, 42)])).toEqual(["ROBINET"]);
    expect(texts([word("DN 20", 60, 30)], [word("20", 78, 12)])).toEqual(["DN 20"]);
  });

  it("keeps what a cut reading adds past the words kept, and drops a label the other part read in two pieces", () => {
    expect(texts([word("MUR BÉTON", 40, 50)], [word("BÉTON ARMÉ", 64, 56, true)])).toEqual(["BÉTON ARMÉ", "MUR BÉTON"]);
    expect(texts([word("VANNE EF", 40, 48), word("DN20 CUIVRE", 90, 66)], [word("EF DN20", 76, 38)])).toEqual(["DN20 CUIVRE", "VANNE EF"]);
  });

  it("keeps neighbours, and the overlapping words of one part", () => {
    expect(texts([word("EF", 60, 12)], [word("ECS", 74, 18)])).toEqual(["ECS", "EF"]);
    expect(texts([word("EF", 60, 12), word("EU", 62, 12)])).toEqual(["EF", "EU"]);
  });
});
