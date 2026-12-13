import { beforeEach, describe, expect, it, vi } from "vitest";

import { executeEstimateBatch } from "@/lib/estimates/batch";
import { ESTIMATE_BATCH_MAX_BODY_BYTES as limit } from "@/lib/estimates/batch-contracts";

import { POST } from "./route";

vi.mock("@/lib/estimates/batch", () => ({
  executeEstimateBatch: vi.fn(async () => ({ committed: false })),
}));

const versionId = "11111111-1111-4111-8111-111111111111";
const token = "2026-09-10T12:23:54.001234Z";
const operations = [{
  op: "update", id: "22222222-2222-4222-8222-222222222222", data: { title: "Tuyau 🧰 2 m²" },
}];
const payload = new TextEncoder().encode(JSON.stringify({ operations }));

function send(parts: Uint8Array[], open = false, mediaType = "application/json") {
  const cancel = vi.fn();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      if (!open) controller.close();
    },
    cancel,
  });
  const request = new Request(`http://localhost/api/estimates/${versionId}/batch?dry_run=true`, {
    method: "POST",
    headers: { "content-type": mediaType, "if-match": token, "content-length": "1" },
    body, duplex: "half",
  } as RequestInit);
  return { body, cancel, response: POST(request, { params: Promise.resolve({ versionId }) }) };
}

describe("estimate batch request body", () => {
  beforeEach(() => vi.clearAllMocks());

  it("does not reserve a full MiB for a title edit", async () => {
    let largest = 0;
    vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (typeof args[0] === "number") largest = Math.max(largest, args[0]);
        return Reflect.construct(target, args);
      },
    }));
    try {
      expect((await send([payload]).response).status).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(largest).toBeLessThanOrEqual(8192);
  });

  it("accepts exactly 1 MiB and decodes UTF-8 across a block boundary", async () => {
    const split = payload.indexOf(0xf0) + 1;
    const padded = new Uint8Array(limit).fill(32);
    padded.set(payload, 8193 - split);
    const { response, body } = send([
      padded.subarray(0, 1), padded.subarray(1, 2), padded.subarray(2, 8192),
      padded.subarray(8192, 8194), padded.subarray(8194),
    ], false, "application/json; charset=utf-8");
    expect((await response).status).toBe(200);
    expect(executeEstimateBatch).toHaveBeenCalledWith(
      versionId, operations, expect.objectContaining({ dryRun: true, concurrencyToken: token }),
    );
    expect(body.locked).toBe(false);
  });

  it("checks the byte limit before rejecting malformed UTF-8 and cancels the stream", async () => {
    const { response, body, cancel } = send([
      Uint8Array.of(0xff), new Uint8Array(limit - 1), Uint8Array.of(1),
    ], true);
    const result = await response;
    expect(result.status).toBe(413);
    expect(await result.json()).toMatchObject({ error: { code: "ESTIMATE_BATCH_PAYLOAD_TOO_LARGE" } });
    expect(cancel).toHaveBeenCalledOnce();
    expect(body.locked).toBe(false);
    expect(executeEstimateBatch).not.toHaveBeenCalled();
  });

  it("rejects malformed UTF-8 even within an otherwise valid title", async () => {
    const bad = payload.slice();
    const split = bad.indexOf(0xf0) + 1;
    bad[split] = 0xff;
    const { response, body } = send([bad.subarray(0, split), bad.subarray(split)]);
    expect((await response).status).toBe(400);
    expect(body.locked).toBe(false);
    expect(executeEstimateBatch).not.toHaveBeenCalled();
  });

  it("releases the reader if the transport fails during a read", async () => {
    let calls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (calls++ === 0) controller.enqueue(payload);
        else controller.error(new Error("Connection interrupted"));
      },
    });
    const request = new Request(`http://localhost/api/estimates/${versionId}/batch`, {
      method: "POST", headers: { "content-type": "application/json" }, body, duplex: "half",
    } as RequestInit);
    const response = await POST(request, { params: Promise.resolve({ versionId }) });
    expect(response.status).toBe(400);
    expect(body.locked).toBe(false);
    expect(executeEstimateBatch).not.toHaveBeenCalled();
  });

  it.each([
    [Uint8Array.of(0xc3), Uint8Array.of(0x20)],
    [Uint8Array.of(0xf0, 0x9f), new Uint8Array()],
    [new Uint8Array(), new Uint8Array()],
  ])("rejects invalid or incomplete input and releases the reader (%#)", async (a, b) => {
    const { response, body } = send([a, b]);
    expect((await response).status).toBe(400);
    expect(body.locked).toBe(false);
    expect(executeEstimateBatch).not.toHaveBeenCalled();
  });

  it("rejects other media types without reading the stream", async () => {
    const { response, body } = send([payload], false, "text/plain");
    expect((await response).status).toBe(400);
    expect(await new Response(body).bytes()).toEqual(payload);
    expect(executeEstimateBatch).not.toHaveBeenCalled();
  });
});
