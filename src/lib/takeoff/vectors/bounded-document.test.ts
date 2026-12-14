import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./extraction", () => ({ createVectorDocumentReader: vi.fn(), extractVectorPage: vi.fn() }));

import { boundedVectorDocument } from "./bounded-document";
import { createVectorDocumentReader, extractVectorPage, type VectorPageExtraction } from "./extraction";

const bytes = new Uint8Array([37, 80, 68, 70]);

function page(n: number, kb = 80 * 1024): VectorPageExtraction {
  return { page: n, pages: 12, width: 600, height: 400, userUnit: 1, rotate: 0,
    layers: [], groups: [], paths: [], points: new Float32Array(), texts: [],
    counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: kb, heap_used_mb: 20 } };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("a bounded vector document", () => {
  it("keeps at most four small pages, drops a heavy process and isolates other bytes", async () => {
    const events: string[] = [];
    let opened = 0;
    vi.mocked(createVectorDocumentReader).mockImplementation(source => {
      expect(source).toBe(bytes);
      const id = ++opened;
      return {
        read: async n => {
          events.push(`read ${id}:${n}`);
          return page(n, n === 5 ? 128 * 1024 : undefined);
        },
        close: async () => { events.push(`close ${id}`); },
      };
    });
    const document = boundedVectorDocument(bytes, 4);
    for (let n = 1; n <= 6; n++) expect((await document.extract(bytes, n)).page).toBe(n);
    const other = bytes.slice();
    vi.mocked(extractVectorPage).mockImplementationOnce(async source => {
      expect(source).toBe(other);
      events.push("other");
      return page(7);
    });
    await document.extract(other, 7);
    expect(events).toEqual(["read 1:1", "read 1:2", "read 1:3", "read 1:4", "close 1",
      "read 2:5", "close 2", "read 3:6", "close 3", "other"]);
    await document.close();
    await expect(document.extract(bytes, 8)).rejects.toThrow("terminée");
  });

  it("forwards the page budget and waits for a cancelled read to close, even during shutdown", async () => {
    const leaving = Promise.withResolvers<void>();
    const controller = new AbortController();
    const options = { timeoutMs: 1357, signal: controller.signal, includeFilledSymbols: true };
    const close = vi.fn(() => leaving.promise);
    vi.mocked(createVectorDocumentReader).mockReturnValueOnce({
      read(n, received) {
        expect(received).toBe(options);
        return new Promise((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => reject(new Error(`page ${n} aborted`)));
        });
      },
      close,
    });
    const document = boundedVectorDocument(bytes, 4);
    const current = document.extract(bytes, 2, options);
    controller.abort();
    await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
    let done = false;
    const shutdown = document.close().then(() => { done = true; });
    await new Promise(resolve => setImmediate(resolve));
    expect(done).toBe(false);
    leaving.resolve();
    await expect(current).rejects.toThrow("page 2 aborted");
    await shutdown;
    expect(close).toHaveBeenCalledOnce();
  });
});
