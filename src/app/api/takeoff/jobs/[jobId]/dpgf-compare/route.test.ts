import { beforeEach, describe, expect, it, vi } from "vitest";
import { DPGF_SUMMARY_MEDIA_TYPE, projectDpgfSummary } from "@/lib/takeoff/dpgf-comparison-contracts";
import { comparisonFixture, JOB_ID, VERSION_ID } from "@/lib/takeoff/read-contracts.test-fixtures";
import { fetchDpgfTakeoffComparison, fetchTakeoffActiveRiskAlerts } from "@/lib/takeoff/server";
import { GET } from "./route";

vi.mock("@/lib/takeoff/server", async () => ({
  parseTakeoffDpgfComparisonQuery: (await import("@/lib/takeoff/query-parsers")).parseTakeoffDpgfComparisonQuery,
  fetchDpgfTakeoffComparison: vi.fn(),
  fetchTakeoffActiveRiskAlerts: vi.fn(),
}));

function request(accept: string) {
  const url = "http://localhost/api/takeoff/jobs/" + JOB_ID + "/dpgf-compare?version_id=" + VERSION_ID + "&page_size=1";
  return GET(new Request(url, { headers: { Accept: accept } }), { params: Promise.resolve({ jobId: JOB_ID }) });
}

describe("DPGF comparison representations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchDpgfTakeoffComparison).mockResolvedValue(comparisonFixture());
    vi.mocked(fetchTakeoffActiveRiskAlerts).mockResolvedValue([]);
  });

  it("only sends counters and identity for an explicit summary request", async () => {
    const response = await request(DPGF_SUMMARY_MEDIA_TYPE);
    expect(response.status).toBe(200);
    expect(response.headers.get("Vary")).toBe("Accept");
    expect(response.headers.get("Content-Type")).toBe(DPGF_SUMMARY_MEDIA_TYPE);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, data: projectDpgfSummary(comparisonFixture()) });
    expect(fetchDpgfTakeoffComparison).toHaveBeenCalledWith(JOB_ID,
      expect.objectContaining({ version_id: VERSION_ID, view: "all", page_size: 1 }));
    expect(fetchTakeoffActiveRiskAlerts).toHaveBeenCalledOnce();
  });

  it.each(["*/*", "application/json", DPGF_SUMMARY_MEDIA_TYPE + ";q=0"])("keeps all details for %s", async accept => {
    const response = await request(accept);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("application/json");
    expect(response.headers.get("Vary")).toBe("Accept");
    expect(await response.json()).toEqual({ ok: true, data: comparisonFixture() });
  });

  it("refuses an inconsistent candidate list even if that list is not sent", async () => {
    const invalid = comparisonFixture();
    invalid.manual_link_candidates = [];
    vi.mocked(fetchDpgfTakeoffComparison).mockResolvedValue(invalid);
    const response = await request(DPGF_SUMMARY_MEDIA_TYPE);
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.json()).toMatchObject({ ok: false });
  });
});
