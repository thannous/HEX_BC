import { beforeEach, describe, expect, it, vi } from "vitest";
import { DPGF_REVIEW_MEDIA_TYPE, DPGF_QUANTITIES_MEDIA_TYPE, DPGF_SUMMARY_MEDIA_TYPE, projectDpgfSummary } from "@/lib/takeoff/dpgf-comparison-contracts";
import { comparisonFixture, decisionFixture, JOB_ID, LINE_ID, VERSION_ID } from "@/lib/takeoff/read-contracts.test-fixtures";
import { buildDpgfQuantityBatch, prepareTakeoffDpgfComparison } from "@/lib/takeoff/dpgf-compare";
import { fetchDpgfTakeoffComparison, fetchDpgfQuantityBatch, fetchDpgfReviewPages } from "@/lib/takeoff/dpgf-comparison-server";
import { fetchTakeoffActiveRiskAlerts } from "@/lib/takeoff/risk-radar-server";
import { GET } from "./route";

vi.mock("@/lib/takeoff/dpgf-comparison-server", () => ({
  fetchDpgfTakeoffComparison: vi.fn(),
  fetchDpgfQuantityBatch: vi.fn(),
  fetchDpgfReviewPages: vi.fn(),
}));
vi.mock("@/lib/takeoff/risk-radar-server", () => ({ fetchTakeoffActiveRiskAlerts: vi.fn() }));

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

  it("bounds a read-only batch with 2,001 candidates and resumes exactly at the next line", async () => {
    const lines = Array.from({ length: 2001 }, (_, index) => ({
      estimate_item_id: "c3333333-3333-4333-8333-" + String(index).padStart(12, "0"),
      title: "Vanne", description: null, quantity: 3, unit: "u", position: index,
      source_page: null, source_file_name: "DPGF.xlsx",
    }));
    const takeoffLines = lines.map((row, i) => ({
      item_id: "d4444444-4444-4444-8444-" + String(i).padStart(12, "0"),
      designation: row.title, quantity: 5, unit: row.unit, source_page: 1 + Math.floor(i / 12),
      source_file_name: "Plans.pdf", confidence: .9, evidence: "Lecture de la vanne", metadata: {},
    }));
    vi.mocked(fetchDpgfQuantityBatch).mockImplementation(async (jobId, query) =>
      buildDpgfQuantityBatch({ jobId, versionId: query.version_id, dpgfLines: lines, takeoffLines, cursor: query.cursor }));
    const first = await (await request(DPGF_QUANTITIES_MEDIA_TYPE, "&mode=lecture", "")).json();
    expect(first.data.pagination).toEqual({ page_size: 2000, total: 2001, next_cursor: expect.any(String) });
    expect(first.data.rows).toHaveLength(2000);
    expect(first.data.rows.every((row: { retained_quantity: number }) => row.retained_quantity === 5)).toBe(true);
    expect(fetchDpgfQuantityBatch).toHaveBeenCalledOnce();
    expect(fetchTakeoffActiveRiskAlerts).toHaveBeenCalledOnce();
    expect(fetchDpgfTakeoffComparison).not.toHaveBeenCalled();
    const cursor = encodeURIComponent(first.data.pagination.next_cursor);
    const last = await (await request(DPGF_QUANTITIES_MEDIA_TYPE, "&mode=lecture&cursor=" + cursor, "")).json();
    expect(last.data.pagination.next_cursor).toBeNull();
    expect(last.data.rows).toEqual([{ line_id: lines[2000].estimate_item_id, retained_quantity: 5 }]);
    expect(fetchDpgfQuantityBatch).toHaveBeenCalledTimes(2);
  });

  it("validates the last row before returning a quantity batch", async () => {
    const page = comparisonFixture();
    page.summary.total_lines = 201;
    page.pagination = { total: 201, page_size: 2000, next_cursor: null };
    page.rows = Array.from({ length: 201 }, (_, i) => {
      const row = structuredClone(page.rows[0]);
      row.line_id = row.dpgf.estimate_item_id = "c3333333-3333-4333-8333-" + String(i).padStart(12, "0");
      return row;
    });
    page.rows[200].linked_takeoff_items[0].item_id = VERSION_ID;
    vi.mocked(fetchDpgfQuantityBatch).mockResolvedValue(page);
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
    expect(fetchDpgfQuantityBatch).not.toHaveBeenCalled();
  });

  function reviewPages() {
    const dpgfLines = Array.from({ length: 401 }, (_, index) => ({
      estimate_item_id: "c3333333-3333-4333-8333-" + String(index).padStart(12, "0"),
      title: "Vanne", description: null, quantity: 3, unit: "u", position: index,
      source_page: null, source_file_name: "DPGF.xlsx",
    }));
    const page = prepareTakeoffDpgfComparison({
      jobId: JOB_ID, versionId: VERSION_ID, dpgfLines, takeoffLines: [], pageSize: 200,
    });
    const first = page();
    const second = page(first.pagination.next_cursor);
    return [first, second, page(second.pagination.next_cursor)];
  }

  it("keeps all review rows and page boundaries with a single set of candidates", async () => {
    const pages = reviewPages();
    vi.mocked(fetchDpgfReviewPages).mockResolvedValue(pages);
    const response = await request(DPGF_REVIEW_MEDIA_TYPE, "", "&page_size=200");
    expect(response.status).toBe(200);
    expect(response.headers.get("Vary")).toBe("Accept");
    expect(response.headers.get("Content-Type")).toBe(DPGF_REVIEW_MEDIA_TYPE);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const { data } = await response.json();
    expect(data.projection).toBe("review");
    expect(data.manual_link_candidates).toEqual(pages[0].manual_link_candidates);
    expect(data.pages).toEqual(pages.map(({ rows, summary, pagination }) => ({ rows, summary, pagination })));
    expect(fetchTakeoffActiveRiskAlerts).toHaveBeenCalledOnce();
    expect(fetchDpgfTakeoffComparison).not.toHaveBeenCalled();
  });

  it("does not finish an alert error while proof synchronization is still running", async () => {
    let completed = false;
    vi.mocked(fetchDpgfReviewPages).mockImplementation(async () => {
      // A failed alert settles in the current turn. Proofs finish in the next one.
      await new Promise(resolve => setImmediate(resolve));
      completed = true;
      return reviewPages();
    });
    vi.mocked(fetchTakeoffActiveRiskAlerts).mockRejectedValueOnce(new Error("alert read failed"));
    const response = await request(DPGF_REVIEW_MEDIA_TYPE, "", "&page_size=200");
    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(completed).toBe(true);
  });

  it("preserves the next cursor before a large UTF-8 section", async () => {
    const pages = reviewPages();
    pages[1].rows[0].dpgf.description = "é".repeat(1_600_000);
    vi.mocked(fetchDpgfReviewPages).mockResolvedValue(pages);
    const { data } = await (await request(DPGF_REVIEW_MEDIA_TYPE, "", "&page_size=200")).json();
    expect(data.pages).toHaveLength(1);
    expect(data.pages[0].pagination.next_cursor).toBe(pages[0].pagination.next_cursor);
  });

  it("rejects malformed rows beyond the first section", async () => {
    const pages = reviewPages();
    pages[1].rows[0].line_id = "invalid";
    vi.mocked(fetchDpgfReviewPages).mockResolvedValue(pages);
    const response = await request(DPGF_REVIEW_MEDIA_TYPE, "", "&page_size=200");
    expect(response.status).toBeGreaterThanOrEqual(500);
  });

  it.each([["", ""], ["", "&page_size=1"], ["&mode=lecture", "&page_size=200"]])(
    "keeps the original single-page semantics for %s %s", async (mode, size) => {
      const response = await request(DPGF_REVIEW_MEDIA_TYPE, mode, size);
      expect(response.headers.get("Content-Type")).toContain("application/json");
      expect(await response.json()).toEqual({ ok: true, data: comparisonFixture() });
      expect(fetchDpgfReviewPages).not.toHaveBeenCalled();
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
