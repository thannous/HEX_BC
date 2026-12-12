import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { readPlanCopyDigest } from "./plan-copy-digest-server";
import { PLAN_FILE_MAX_SIZE_BYTES } from "./plans";

const file = {
  id: "file", plan_set_id: "set", file_name: "plan.pdf",
  file_path: "tenant/set/file/plan.pdf", file_size_bytes: 5,
};

function source(parts: number[][], denied = false) {
  const cancel = vi.fn();
  const data = new ReadableStream<Uint8Array>({
    pull(controller) {
      const bytes = parts.shift();
      if (bytes) controller.enqueue(new Uint8Array(bytes));
      else controller.close();
    },
    cancel,
  }, { highWaterMark: 0 });
  const asStream = vi.fn(async () => denied ? { data: null, error: new Error("Denied") } : { data, error: null });
  const download = vi.fn(() => ({ asStream }));
  const context = {
    tenantId: "tenant",
    supabase: { storage: { from: () => ({ download }) } },
  } as unknown as Parameters<typeof readPlanCopyDigest>[0];
  return { context, download, asStream, cancel, data };
}

describe("readPlanCopyDigest", () => {
  it("hashes the original binary stream across chunk boundaries", async () => {
    const { context, asStream, data } = source([[0], [1, 252, 253], [255]]);
    const expected = createHash("sha256").update(new Uint8Array([0, 1, 252, 253, 255])).digest("hex");
    expect(await readPlanCopyDigest(context, file)).toBe(expected);
    expect(asStream).toHaveBeenCalledOnce();
    expect(data.locked).toBe(false);
  });

  it("rejects inaccessible and truncated files and cancels excess bytes", async () => {
    expect(await readPlanCopyDigest(source([], true).context, file)).toBeNull();
    expect(await readPlanCopyDigest(source([[1, 2], [3]]).context, file)).toBeNull();
    const { context, cancel, data } = source([[0, 1, 2, 3], [4, 5], [6]]);
    expect(await readPlanCopyDigest(context, file)).toBeNull();
    expect(cancel).toHaveBeenCalledOnce();
    expect(data.locked).toBe(false);
  });

  it("releases the reader and never attests an interrupted stream, even after the expected size", async () => {
    const { context, asStream } = source([]);
    const failure = new Error("Interruption");
    const data = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(5)); },
      pull(controller) { controller.error(failure); },
    }, { highWaterMark: 0 });
    asStream.mockResolvedValueOnce({ data, error: null });
    await expect(readPlanCopyDigest(context, file)).rejects.toBe(failure);
    expect(data.locked).toBe(false);
  });

  it("rejects another tenant's path and invalid declared sizes before storage", async () => {
    const { context, download } = source([]);
    for (const mismatch of [{ file_path: "other/set/file/plan.pdf" }, { file_size_bytes: 0 },
      { file_size_bytes: PLAN_FILE_MAX_SIZE_BYTES + 1 }]) {
      expect(await readPlanCopyDigest(context, { ...file, ...mismatch })).toBeNull();
    }
    expect(download).not.toHaveBeenCalled();
  });
});
