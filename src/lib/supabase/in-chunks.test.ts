import { describe, expect, it } from "vitest";

import { IN_FILTER_CHUNK_SIZE, selectInChunks } from "./in-chunks";

describe("selectInChunks", () => {
  it("runs chunks with bounded concurrency while preserving deterministic chunk order", async () => {
    const total = IN_FILTER_CHUNK_SIZE * 6;
    const values = Array.from({ length: total }, (_, index) => `id-${String(index).padStart(4, "0")}`);
    let active = 0;
    let peak = 0;
    const waiting: Array<{ chunkIndex: number; resolve: () => void }> = [];
    let flush: ReturnType<typeof setTimeout> | undefined;

    const result = await selectInChunks(values, async (chunk) => {
      const chunkIndex = Number(chunk[0].slice(3)) / IN_FILTER_CHUNK_SIZE;
      active += 1;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => {
        waiting.push({ chunkIndex, resolve });
        flush ??= setTimeout(() => {
          flush = undefined;
          for (const entry of waiting.splice(0).sort((a, b) => b.chunkIndex - a.chunkIndex)) {
            entry.resolve();
          }
        }, 0);
      });
      active -= 1;
      return { data: chunk.map((id) => ({ id })), error: null };
    });

    expect(result.error).toBeNull();
    expect(result.data).toHaveLength(total);
    expect(result.data.map((row) => row.id)).toEqual(values);
    expect(peak).toBe(4);
  });

  it("stops scheduling further chunks and returns the earliest error with no rows", async () => {
    const values = Array.from({ length: IN_FILTER_CHUNK_SIZE * 6 }, (_, index) => `id-${index}`);
    const startedChunks: number[] = [];

    const result = await selectInChunks(
      values,
      async (chunk) => {
        const chunkIndex = Number(chunk[0].slice(3)) / IN_FILTER_CHUNK_SIZE;
        startedChunks.push(chunkIndex);
        if (chunkIndex === 1) {
          return { data: null, error: { code: "XX001", message: "chunk 1 failed" } };
        }
        return { data: chunk.map((id) => ({ id })), error: null };
      },
      { concurrency: 2 }
    );

    expect(result).toEqual({
      data: [],
      error: { code: "XX001", message: "chunk 1 failed" },
    });
    expect(startedChunks.length).toBeLessThan(6);
  });
});
