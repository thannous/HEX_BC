import type { PDFPageProxy } from "pdfjs-dist";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { readPlanSheetImage } from "@/lib/imports/pdf-zone-reader-ocr";
import { readSheetOcr } from "./plan-sheet-ocr";

vi.mock("@/lib/imports/pdf-zone-reader-ocr", () => ({ readPlanSheetImage: vi.fn() }));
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
