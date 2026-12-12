import { beforeEach, describe, expect, it, vi } from "vitest";
import { DPGF_QUANTITIES_MEDIA_TYPE, DPGF_SUMMARY_MEDIA_TYPE, projectDpgfSummary } from "@/lib/takeoff/dpgf-comparison-contracts";
import { comparisonFixture, decisionFixture, JOB_ID, LINE_ID, VERSION_ID } from "@/lib/takeoff/read-contracts.test-fixtures";
import { prepareTakeoffDpgfComparison } from "@/lib/takeoff/dpgf-compare";
import { fetchDpgfTakeoffComparison, prepareDpgfQuantityPages, fetchTakeoffActiveRiskAlerts } from "@/lib/takeoff/server";
import { GET } from "./route";

vi.mock("@/lib/takeoff/server", async () => ({
  parseTakeoffDpgfComparisonQuery: (await import("@/lib/takeoff/query-parsers")).parseTakeoffDpgfComparisonQuery,
  fetchDpgfTakeoffComparison: vi.fn(),
  prepareDpgfQuantityPages: vi.fn(),
  fetchTakeoffActiveRiskAlerts: vi.fn(),
}));

function request(accept: string, extra = "", size = "&page_size=1") {
  const url = "http://localhost/api/takeoff/jobs/" + JOB_ID + "/dpgf-compare?version_id=" + VERSION_ID + size + extra;
  return GET(new Request(url, { headers: { Accept: accept } }), { params: Promise.resolve({ jobId: JOB_ID }) });
}

describe("DPGF comparison representations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchDpgfTakeoffComparison).mockResolvedValue(comparisonFixture());
    vi.mocked(fetchTakeoffActiveRiskAlerts).mockResolvedValue([]);
  });

  it("bounds a read-only request to ten ordinary pages and resumes exactly at the next line", async () => {
    const lines = Array.from({ length: 2001 }, (_, index) => ({
      estimate_item_id: "c3333333-3333-4333-8333-" + String(index).padStart(12, "0"),
      title: "Ligne " + index, description: null, quantity: 3, unit: "u", position: index,
      source_page: null, source_file_name: "DPGF.xlsx",
    }));
    const read = vi.fn(prepareTakeoffDpgfComparison({
      jobId: JOB_ID, versionId: VERSION_ID, dpgfLines: lines, takeoffLines: [], view: "all", pageSize: 200,
    }));
    vi.mocked(prepareDpgfQuantityPages).mockResolvedValue(read);
    const first = await (await request(DPGF_QUANTITIES_MEDIA_TYPE, "&mode=lecture", "")).json();
    expect(first.data.pagination).toEqual({ page_size: 2000, total: 2001, next_cursor: expect.any(String) });
    expect(first.data.rows).toHaveLength(2000);
    expect(read).toHaveBeenCalledTimes(10);
    expect(prepareDpgfQuantityPages).toHaveBeenCalledOnce();
    expect(fetchTakeoffActiveRiskAlerts).toHaveBeenCalledOnce();
    expect(fetchDpgfTakeoffComparison).not.toHaveBeenCalled();
    const cursor = encodeURIComponent(first.data.pagination.next_cursor);
    const last = await (await request(DPGF_QUANTITIES_MEDIA_TYPE, "&mode=lecture&cursor=" + cursor, "")).json();
    expect(last.data.pagination.next_cursor).toBeNull();
    expect(last.data.rows).toEqual([{ line_id: lines[2000].estimate_item_id, retained_quantity: null }]);
    expect(read).toHaveBeenCalledTimes(11);
  });

  it("validates the last ordinary page before returning a quantity batch", async () => {
    const read = (cursor?: string | null) => {
      const page = comparisonFixture();
      page.summary.total_lines = 2;
      page.pagination = { total: 2, page_size: 1, next_cursor: cursor ? null : "suite" };
      if (cursor) {
        page.rows[0].line_id = page.rows[0].dpgf.estimate_item_id = VERSION_ID;
        page.manual_link_candidates = [];
      }
      return page;
    };
    vi.mocked(prepareDpgfQuantityPages).mockResolvedValue(read);
    const response = await request(DPGF_QUANTITIES_MEDIA_TYPE, "&mode=lecture", "");
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.json()).toMatchObject({ ok: false });
  });

  it("compares protected quantities rounded to the line unit without synchronizing proofs", async () => {
    const response = await request(DPGF_QUANTITIES_MEDIA_TYPE, "&mode=lecture");
    expect(response.status).toBe(200);
    expect(response.headers.get("Vary")).toBe("Accept");
    expect(response.headers.get("Content-Type")).toBe(DPGF_QUANTITIES_MEDIA_TYPE);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ ok: true, data: {
      projection: "quantities", job_id: JOB_ID, version_id: VERSION_ID, view: "all",
      pagination: comparisonFixture().pagination, rows: [{ line_id: LINE_ID, retained_quantity: 13 }],
    } });
    expect(fetchDpgfTakeoffComparison).toHaveBeenCalledWith(JOB_ID,
      expect.objectContaining({ mode: "lecture", view: "all" }));
    expect(fetchTakeoffActiveRiskAlerts).toHaveBeenCalledOnce();
  });

  it("preserves the retained contribution of earlier takeoffs but excludes out-of-scope lines", async () => {
    const page = comparisonFixture();
    const row = page.rows[0];
    row.takeoff_quantity = null;
    row.dpgf_quantity = 5;
    row.composition = {
      earlier: [], double_counted: [], earlier_quantity: 6, earlier_protective: 1, earlier_printed_gap: 0, total_quantity: 6,
    };
    vi.mocked(fetchDpgfTakeoffComparison).mockResolvedValue(page);
    const send = async () => (await (await request(DPGF_QUANTITIES_MEDIA_TYPE, "&mode=lecture")).json()).data.rows;
    expect(await send()).toEqual([{ line_id: LINE_ID, retained_quantity: 7 }]);
    row.applied_decision = { ...decisionFixture(), decision: "out_of_scope" };
    expect(await send()).toEqual([{ line_id: LINE_ID, retained_quantity: null }]);
  });

  it.each(["", "&view=exceptions_only&mode=lecture"])("does not start proof writes on invalid quantity query %s", async extra => {
    expect((await request(DPGF_QUANTITIES_MEDIA_TYPE, extra)).status).toBe(400);
    expect(fetchDpgfTakeoffComparison).not.toHaveBeenCalled();
    expect(fetchTakeoffActiveRiskAlerts).not.toHaveBeenCalled();
    expect(prepareDpgfQuantityPages).not.toHaveBeenCalled();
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
