import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { packGatingLines } from "./send-gating-lines";
import { fetchEstimateSendGating } from "./version-lifecycle-client";

const versionId = "11111111-2222-4333-8444-555555555555";
const ids = Array.from({ length: 133 }, (_, index) => "33333333-2222-4333-8444-" + String(index).padStart(12, "0"));
const rows = ids.map(id => ({ id, item_type: "line" }));
const header = "X-Estimate-Line-Set";
const digest = createHash("sha256").update(JSON.stringify([versionId, ids])).digest("hex");
const flag = {
  key: "missing_price", severity: "blocking", category: "estimate_quality", label: "Prix", description: "À corriger",
  count: ids.length, details: { example: true },
} as const;
const state = {
  canSend: false, draft: true, checkedAt: "2026-03-01T10:00:00Z", versionUpdatedAt: "2026-03-01T10:00:00Z",
  stalePriceDays: 30, warningFlags: [],
};
const full = { gating: { ...state, blockingFlags: [{ ...flag, item_ids: ids }] } };
const mask = "f".repeat(33) + "1";
const compact = { lineSet: digest, byLine: { ...state, blockingFlags: [{ ...flag, lineMask: mask }] } };

function serve(...responses: unknown[]) {
  const request = vi.fn();
  for (const data of responses) request.mockResolvedValueOnce(Response.json({ ok: true, data }));
  vi.stubGlobal("fetch", request);
  return request;
}

beforeEach(() => { vi.stubGlobal("crypto", webcrypto); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("editor send preview", () => {
  it("uses only the digest of the confirmed lines and restores every correction in server order", async () => {
    const request = serve(compact);
    const input = [...rows].reverse();
    input.push({ id: "lot", item_type: "section" });
    const data = await fetchEstimateSendGating(versionId, undefined, input);
    expect(data).toEqual({ ...state, blockingFlags: [{ ...flag, itemIds: ids }] });
    const [url, options] = request.mock.calls[0];
    expect(url).toBe("/api/estimates/" + versionId + "/gating");
    expect(new Headers(options.headers).get(header)).toBe(digest);
    expect(JSON.stringify(options)).not.toContain(ids[0]);
    expect(input[0].id).toBe(ids.at(-1));
  });

  it("accepts a legacy server and leaves actual sends, small or ambiguous documents uncompressed", async () => {
    const request = serve(full, full, full, full);
    for (const input of [rows, undefined, rows.slice(0, 3), [...rows, rows[0]]]) {
      const data = await fetchEstimateSendGating(versionId, undefined, input);
      expect(data.blockingFlags[0].itemIds).toEqual(ids);
    }
    expect(request.mock.calls.map(([, options]) => new Headers(options.headers).get(header))).toEqual([digest, null, null, null]);
  });

  it.each([
    { ...compact, lineSet: digest.toUpperCase() },
    ...[mask.slice(1), mask.slice(0, -1) + "2", "0".repeat(34), "x".repeat(34)].map(lineMask => ({
      ...compact, byLine: { ...state, blockingFlags: [{ ...flag, lineMask }] },
    })),
    { ...compact, byLine: { ...compact.byLine, warningFlags: null } },
    { ...compact, byLine: { ...compact.byLine, versionUpdatedAt: undefined } },
    { ...compact, byLine: { ...compact.byLine, blockingFlags: [{ ...flag, count: 132, lineMask: mask }] } },
    { ...compact, byLine: { ...compact.byLine, blockingFlags: [{ ...flag, lineMask: mask, item_ids: ids }] } },
    { ...compact, byLine: { ...compact.byLine, blockingFlags: [{ ...flag, item_ids: [null] }] } },
  ])("falls back to a single full read on invalid packed data %#", async invalid => {
    const request = serve(invalid, full);
    expect((await fetchEstimateSendGating(versionId, undefined, rows)).blockingFlags[0].itemIds).toEqual(ids);
    expect(request).toHaveBeenCalledTimes(2);
    expect(new Headers(request.mock.calls[1][1].headers).has(header)).toBe(false);
  });

  it.each([undefined, { subtle: { digest: async () => { throw new Error("unavailable"); } } }])(
    "can use the ordinary read when the digest is unavailable %#", async crypto => {
      vi.stubGlobal("crypto", crypto);
      const request = serve(full);
      expect((await fetchEstimateSendGating(versionId, undefined, rows)).blockingFlags[0].itemIds).toEqual(ids);
      expect(new Headers(request.mock.calls[0][1].headers).has(header)).toBe(false);
    }
  );

  it("keeps all sparse and non-line flags alongside packed warnings", async () => {
    const warning = { ...flag, key: "missing_quantity", severity: "warning", count: 9 };
    const documents = { ...flag, label: "Documents", count: 3, item_ids: ["document"] };
    serve({ ...compact, byLine: { ...state, blockingFlags: [documents],
      warningFlags: [{ ...warning, lineMask: "ff" + "0".repeat(31) + "1" }],
    } });
    const data = await fetchEstimateSendGating(versionId, undefined, rows);
    expect(data.blockingFlags).toEqual([{ ...flag, label: "Documents", count: 3, itemIds: ["document"] }]);
    expect(data.warningFlags).toEqual([{ ...warning, itemIds: [...ids.slice(0, 8), ids.at(-1)] }]);
  });

  it("does not retry a refused preview or accept compact data on a normal read", async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: false }, { status: 403 }));
    vi.stubGlobal("fetch", request);
    await expect(fetchEstimateSendGating(versionId, undefined, rows)).rejects.toMatchObject({ status: 403 });
    expect(request).toHaveBeenCalledTimes(1);
    serve(compact);
    await expect(fetchEstimateSendGating(versionId)).rejects.toThrow();
  });
});

// Check the server's ordered packing independently of the ordinary JSON parser.
describe("send gating line positions", () => {
  it("only replaces dense ordered subsets of the same version and line set", async () => {
    const flagFor = (item_ids: string[]) => ({ ...flag, item_ids, count: item_ids.length });
    const works = ids.slice(20, 32);
    const ordinary = [
      flagFor(ids.slice().reverse()), flagFor(ids.slice(0, 2)), flagFor([...works, "outside"]),
      flagFor([...works, works[6]]), { ...flagFor(works), count: 40 },
    ];
    const result = {
      ...state, blockingFlags: ordinary, warningFlags: [{ ...flagFor(works), severity: "warning" as const }],
    };
    const input = [...rows.slice().reverse(), { id: "lot", item_type: "section" }];
    expect(await packGatingLines(versionId, input, digest, result)).toEqual({ lineSet: digest, byLine: {
      ...result, warningFlags: [{ ...flag, severity: "warning", count: 12, lineMask: "00000fff" + "0".repeat(26) }],
    } });
    expect(await packGatingLines(versionId, input, digest, { ...result, warningFlags: [] }))
      .toEqual({ gating: { ...result, warningFlags: [] } });
    expect(await packGatingLines(versionId + "a", input, digest, result)).toEqual({ gating: result });
    expect(await packGatingLines(versionId, [...input.slice(1), { ...rows[0], id: "new" }], digest, result))
      .toEqual({ gating: result });
  });
});
