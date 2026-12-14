import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchEstimateEditorData } from "./editor-read-client";
import { fetchEstimateSendBlockers } from "./version-lifecycle-client";

vi.mock("./editor-read-client", () => ({ fetchEstimateEditorData: vi.fn() }));

const versionId = "11111111-2222-4333-8444-555555555555";
const lineId = "11111111-2222-4333-8444-666666666666";
const now = "2026-03-01T10:00:00.123456Z";
const alert = { key: "missing_price", category: "estimate_quality", label: "Prix", description: "À corriger" };
const line = { id: lineId, title: "Calorifuge" };
const target = { kind: "lines", lines: [line], more: 7 };
const compact = { versionId, draft: true, checkedAt: now, versionUpdatedAt: now, blockers: [{ ...alert, target }] };
const legacy = {
  draft: true, checkedAt: now, versionUpdatedAt: now, canSend: false, warningFlags: [], stalePriceDays: 30,
  blockingFlags: [{ ...alert, severity: "blocking", count: 1, item_ids: [lineId] }],
};

function serve(data: unknown) {
  const request = vi.fn().mockResolvedValueOnce(Response.json({ ok: true, data }));
  vi.stubGlobal("fetch", request);
  return request;
}

afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe("draft delivery panel", () => {
  it("uses only the correction links returned by the draft summary", async () => {
    const request = serve(compact);
    expect(await fetchEstimateSendBlockers(versionId, now)).toEqual(compact.blockers);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe(`/api/estimates/${versionId}/gating?view=blockers`);
  });

  it.each([
    { ...compact, versionId: lineId }, { ...compact, versionUpdatedAt: "older" }, { ...compact, draft: false },
    { ...compact, blockers: [{ ...alert, target: { ...target, lines: Array(4).fill(line) } }] },
    { ...compact, blockers: [{ ...alert, target: { ...target, more: -1 } }], gating: legacy },
    { gating: { ...legacy, blockingFlags: [{}] } }, { gating: { ...legacy, draft: false } },
  ])("rejects an invalid or mismatched response without reading the full items (#%#)", async data => {
    const request = serve(data);
    await expect(fetchEstimateSendBlockers(versionId, now)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("supports a previous server without fetching the rows for alerts on the version", async () => {
    const old = { ...legacy, blockingFlags: [{ ...legacy.blockingFlags[0], item_ids: [versionId] }] };
    const request = serve({ gating: old });
    expect(await fetchEstimateSendBlockers(versionId, now)).toEqual([{ ...alert, target: null }]);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("supports a previous server when titles are needed and rejects rows from a different revision", async () => {
    const row = { ...line, parent_id: null, item_type: "line", position: 1, version_id: versionId };
    vi.mocked(fetchEstimateEditorData).mockResolvedValueOnce({
      items: [row], version: { updated_at: now, status: "draft" },
    } as never);
    serve({ gating: legacy });
    expect(await fetchEstimateSendBlockers(versionId, now)).toEqual([{ ...alert, target: { ...target, more: 0 } }]);
    expect(fetchEstimateEditorData).toHaveBeenCalledWith(versionId);
    vi.mocked(fetchEstimateEditorData).mockResolvedValueOnce({
      items: [row], version: { updated_at: "newer", status: "draft" },
    } as never);
    serve({ gating: legacy });
    await expect(fetchEstimateSendBlockers(versionId, now)).rejects.toThrow();
  });
});
