import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./count-marks-symbol-reader-server", () => ({ makeSymbolReader: vi.fn() }));
vi.mock("./vectors/bounded-document", () => ({ boundedVectorDocument: vi.fn() }));

import { makeSymbolReader } from "./count-marks-symbol-reader-server";
import { sharedBytes } from "./symbol-thread-protocol";
import { openSymbolReader, setSymbolThreadFactory, SymbolThread } from "./symbol-thread-server";
import { inProcessSymbolThread } from "./symbol-thread.test-utils";
import { boundedVectorDocument } from "./vectors/bounded-document";

// Review of the thread (2026-12-09): a reader kept every plan's bytes it searched until the search ended (up to twelve
// plans of 50 MiB). It now keeps the example's only, which it knows by their identity. The reader is a double here; the
// bytes are fictional.

const geometry = { version: 1 as const, view_box: [0, 0, 100, 100] as [number, number, number, number], rotation: 0 as const,
  user_unit: 1, width: 100, height: 100, plan_file_id: null, plan_generation: null };
const target = { page: 1, geometry, answerId: "a", itemId: "i", fileId: "f", revision: "r" };
const box = { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 };
const search = vi.fn(async () => ({ status: "vector" as const, marks: [] }));

beforeEach(() => {
  search.mockClear();
  vi.mocked(makeSymbolReader).mockResolvedValue(search as never);
  setSymbolThreadFactory(inProcessSymbolThread);
});
afterAll(() => setSymbolThreadFactory(null));

describe("the search's reader in its thread", () => {
  it("hands each plan's page the bytes its call brings, and the example's own bytes by their key", async () => {
    const thread = new SymbolThread(60_000);
    const example = sharedBytes(new Uint8Array([1, 1, 1]));
    const reader = (await openSymbolReader(thread, { bytes: example, key: "example", page: 1, geometry }, box, performance.now() + 60_000))!;
    await reader.search({ ...target, bytes: sharedBytes(new Uint8Array([2, 2])), key: "other" }, []);
    await reader.search({ ...target, bytes: sharedBytes(new Uint8Array([3, 3, 3, 3])), key: "other" }, []);
    await reader.search({ ...target, bytes: sharedBytes(new Uint8Array([1, 1, 1])), key: "example" }, []);
    const handed = search.mock.calls.map((call) => (call as unknown as [{ bytes: Uint8Array }])[0].bytes);
    // The second page of « other » is read from the bytes it brought, not from the first one's, kept.
    expect(handed.map((bytes) => [...bytes])).toEqual([[2, 2], [3, 3, 3, 3], [1, 1, 1]]);
    const source = vi.mocked(makeSymbolReader).mock.calls[0]![0].bytes;
    expect(handed[2]).toBe(source);
    expect(handed[0]).not.toBe(source);
    await reader.close();
    thread.terminate();
  });

  it.each(["complete", "unsuitable", "error", "aborted"])("closes a multipage source on %s", async (outcome) => {
    const thread = new SymbolThread(60_000);
    const bytes = sharedBytes(new Uint8Array([37, 80, 68, 70]));
    const close = vi.fn(async () => undefined);
    const extract = vi.fn();
    vi.mocked(boundedVectorDocument).mockReturnValueOnce({ close, extract });
    if (outcome === "error") vi.mocked(makeSymbolReader).mockRejectedValueOnce(new Error("Page fictive illisible"));
    if (outcome === "unsuitable") vi.mocked(makeSymbolReader).mockResolvedValueOnce(null);
    const signal = outcome === "aborted" ? AbortSignal.abort() : undefined;
    try {
      const opening = openSymbolReader(thread, { bytes, key: "s", page: 1, geometry, multiplePages: true }, box,
        performance.now() + 60_000, signal);
      if (outcome === "error") await expect(opening).rejects.toThrow("Page fictive illisible");
      else {
        const handle = await opening;
        if (outcome === "complete") {
          expect(handle).not.toBeNull();
          expect(close).not.toHaveBeenCalled();
          await handle!.close();
          await handle!.close();
        } else expect(handle).toBeNull();
      }
      expect(vi.mocked(makeSymbolReader).mock.calls.at(-1)?.[4]).toBe(extract);
      expect(close).toHaveBeenCalledTimes(1);
    } finally {
      thread.terminate();
    }
  });

  it("closes nothing in a thread that stopped since the reader opened", async () => {
    const thread = new SymbolThread(60_000);
    const reader = (await openSymbolReader(thread, { bytes: sharedBytes(new Uint8Array([1])), key: "example", page: 1, geometry }, box,
      performance.now() + 60_000))!;
    thread.terminate();
    const calls = vi.spyOn(thread, "call");
    await reader.close();
    expect(calls).not.toHaveBeenCalled();
  });
});
