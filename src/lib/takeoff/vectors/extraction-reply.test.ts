import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";

import { extractVectorPage, extractVectorPageForZones, VECTOR_EXTRACTION_VERSION } from "./extraction";

const worker = vi.hoisted(() => ({ reply: "" }));
vi.mock("node:child_process", () => ({
  spawn: () => {
    const child = new EventEmitter();
    const stdout = new PassThrough();
    return Object.assign(child, {
      connected: true,
      stdin: new PassThrough(),
      stdio: [null, stdout, null, null, new PassThrough()],
      stdout,
      send: () => queueMicrotask(() => stdout.end("__VECTORS__" + worker.reply + "\n")),
      kill: () => child.emit("close"),
    });
  },
}));

function read(pathRuns: unknown, points = new Float32Array([0, 0, 8, 8])) {
  worker.reply = JSON.stringify({
    ok: true, version: VECTOR_EXTRACTION_VERSION, page: 1, pages: 1,
    width: 10, height: 10, userUnit: 1, rotate: 0, view: [0, 0, 10, 10],
    layers: [], groups: [{ layer: null, color: "#000000", width: 1, dash: null }],
    texts: [], fonts: [], pathRuns, points: Buffer.from(points.buffer).toString("base64"),
    counts: { operators: 1, strokePaths: 1, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    memory: { max_rss_kb: 10, heap_used_mb: 1 },
    timings: { operators_ms: 1, walk_ms: 1, text_ms: 1 },
  });
  return extractVectorPage(Uint8Array.of(1), 1);
}

it.each([
  { runs: null }, { runs: "0123" }, { runs: [0, 1, 2] }, { runs: [0, 1, 1, 0] },
  { runs: [0, -1, 2, 0] }, { runs: [0, 1, 2, 0.1] }, { runs: [0, 1, 2, "1"] },
  { runs: [0, 1, 2, null] }, { runs: [0, 1, 2, 6] }, { runs: [0, 1, 3, 0] },
  { runs: [1, 1, 2, 0] }, { runs: [0, 1, 2, 0, 0, 1, 2, -1] },
  { runs: [0, 0, 2, 0] }, { runs: [0, 2, 2, 0] }, { runs: [0, Number.MAX_SAFE_INTEGER, 2, 0] },
  { runs: [] }, { runs: [0, 1, 2, 0, 0, 1, 2, 0] },
])("rejects malformed or out-of-range worker runs before expansion $runs", async ({ runs }) => {
  await expect(read(runs)).rejects.toMatchObject({ reason: "invalid_output" });
  // Even past both limits, no malformed run may be truncated to a uint32 and accepted.
  await expect(extractVectorPageForZones(Uint8Array.of(1), 1, {}, { paths: 0, points: 0 }))
    .rejects.toMatchObject({ reason: "invalid_output" });
});

it.each([0, 4, 16384])("exposes exactly the %i coordinates, even in a pooled buffer", async size => {
  const values = Float32Array.from({ length: size }, (_, i) => i / 2);
  const page = await read(size ? [0, 1, size / 2, 0] : [], values);
  expect(page.points).toEqual(values);
  expect(page.points.byteOffset).toBe(0);
  expect(page.points.buffer.byteLength).toBe(values.byteLength);
});

it("expands consecutive paths with separate vertices, including clipped, closed and filled paths", async () => {
  const page = await read([0, 2, 3, 0, 0, 1, 2, 1, 0, 1, 2, 2, 0, 1, 2, 3, 0, 1, 2, 4, 0, 2, 2, 5],
    new Float32Array(36));
  expect(page.paths).toEqual([
    { group: 0, start: 0, count: 3, closed: false },
    { group: 0, start: 3, count: 3, closed: false },
    { group: 0, start: 6, count: 2, closed: true },
    { group: 0, start: 8, count: 2, closed: true, filled: true },
    { group: 0, start: 10, count: 2, closed: false, clipped: 1 },
    { group: 0, start: 12, count: 2, closed: false, clipped: 2 },
    { group: 0, start: 14, count: 2, closed: false, clipped: 3 },
    { group: 0, start: 16, count: 2, closed: false, clipped: 3 },
  ]);
});
