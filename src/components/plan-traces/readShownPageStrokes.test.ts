import type { PDFPageProxy } from "pdfjs-dist";
import { describe, expect, it, vi } from "vitest";

import { createShownPageStrokesReader } from "./readShownPageStrokes";

vi.mock("pdfjs-dist", () => ({ AnnotationMode: { DISABLE: 0 }, OPS: { beginMarkedContentProps: 1, constructPath: 2, stroke: 3, endMarkedContent: 4 } }));

const empty: { fnArray: number[]; argsArray: unknown[] } = { fnArray: [], argsArray: [] };
const sheet = () => {
  const operators = vi.fn(async () => empty);
  const page = { getViewport: () => ({ width: 900, height: 500, transform: [1, 0, 0, 1, 0, 0] }),
    getOperatorList: operators } as unknown as PDFPageProxy;
  return { page, operators };
};
const signal = () => new AbortController().signal;

describe("strokes shared by the hand tools and pipe reader", () => {
  it("shares an in-flight read without cancelling the other consumer", async () => {
    const { page, operators } = sheet();
    const pending = Promise.withResolvers<typeof empty>();
    operators.mockReturnValueOnce(pending.promise);
    const read = createShownPageStrokesReader();
    const first = new AbortController();
    const cancelled = read(page)(first.signal);
    const hand = read(page)(signal());
    await vi.waitFor(() => expect(operators).toHaveBeenCalledOnce());
    first.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    pending.resolve(empty);
    const result = await hand;
    expect(result).toMatchObject({ status: "read", strokes: { count: 0 } });
    expect(await read(page)(signal())).toBe(result);
    expect(operators).toHaveBeenCalledOnce();
  });

  it("retries after an error and drops a cancelled read without deleting its replacement", async () => {
    const { page, operators } = sheet();
    const read = createShownPageStrokesReader()(page);
    const pending = Promise.withResolvers<typeof empty>();
    operators.mockRejectedValueOnce(new Error("PDF")).mockReturnValueOnce(pending.promise);
    await expect(read(signal())).rejects.toThrow("PDF");
    const controller = new AbortController();
    const cancelled = read(controller.signal);
    await vi.waitFor(() => expect(operators).toHaveBeenCalledTimes(2));
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    const good = await read(signal());
    pending.resolve(empty);
    expect(await read(signal())).toBe(good);
    expect(operators).toHaveBeenCalledTimes(3);
  });

  it("takes one snapshot of a one-shot layer iterator before the operator list arrives", async () => {
    const { page, operators } = sheet();
    const group = { visible: false };
    const layers = new Map([["plan", group]]);
    const read = createShownPageStrokesReader(async () => layers.entries())(page);
    const pending = Promise.withResolvers<typeof empty>();
    operators.mockReturnValueOnce(pending.promise);
    const hidden = read(signal());
    await vi.waitFor(() => expect(operators).toHaveBeenCalledOnce());
    group.visible = true;
    const drawing = { fnArray: [1, 2, 4], argsArray: [["OC", { id: "plan", type: "OCG" }],
      [3, [new Float32Array([0, 10, 10, 1, 100, 10])], null], null] };
    pending.resolve(drawing);
    expect(await hidden).toMatchObject({ status: "read", strokes: { count: 0 } });
    operators.mockResolvedValueOnce(drawing);
    expect(await read(signal())).toMatchObject({ status: "read", strokes: { count: 1 } });
  });

  it("keeps two pages, never reuses a different layer selection or document", async () => {
    const { page, operators } = sheet();
    const other = sheet().page;
    const layers = new Map([["plan", { visible: true }]]);
    const read = createShownPageStrokesReader(async () => layers);
    const initial = await read(page)(signal());
    await read(other)(signal());
    expect(await read(page)(signal())).toBe(initial);
    layers.set("plan", { visible: false });
    expect(await read(page)(signal())).not.toBe(initial);
    await read(other)(signal());
    await read(sheet().page)(signal());
    await read(page)(signal());
    await createShownPageStrokesReader(async () => layers)(page)(signal());
    expect(operators).toHaveBeenCalledTimes(4);
  });
});
