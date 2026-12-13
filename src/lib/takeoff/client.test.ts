import { afterEach, describe, expect, it, vi } from "vitest";

import {
  fetchAllTakeoffDpgfComparison,
  fetchTakeoffDpgfSummary,
  fetchAllTakeoffDpgfQuantities,
  fetchTakeoffDpgfComparison,
  fetchTakeoffLineEvidencePanel,
  fetchTakeoffMappingRules,
  TAKEOFF_READ_REQUEST_TIMEOUT_MS,
} from "@/lib/takeoff/client";
const JOB_ID = "33333333-3333-4333-8333-333333333333";

const DPGF_COMPARE_PAGE_1 = {
  version_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  job_id: JOB_ID,
  view: "all" as const,
  threshold: 0.8,
  summary: {
    reliable_matches: 1,
    to_confirm: 0,
    significant_gaps: 0,
    forced_manual: 0,
    lines_without_proof: 0,
    unused_takeoff_items: 1,
    total_lines: 2,
  },
  rows: [
    {
      line_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      line_label: "Cloison BA13",
      dpgf: {
        estimate_item_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        title: "Cloison BA13",
        description: null,
        quantity: 12,
        unit: "m2",
        source_page: 1,
        source_file_name: "dpgf.xlsx",
        position: 1,
      },
      linked_takeoff_items: [{
        item_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        designation: "Cloison BA13",
        quantity: 12,
        unit: "m2",
        source_page: 3,
        source_file_name: "plans.pdf",
        confidence: 0.91,
        evidence: "Zone cloisons",
        metadata: {},
      }],
      dpgf_quantity: 12,
      takeoff_quantity: 12,
      quantity_unit: "m2",
      matching_score: 0.98,
      confidence_score: 0.93,
      review_status: "reliable_match" as const,
      proofs: [
        {
          proof_id: "proof-1",
          type: "takeoff" as const,
          kind: "fact" as const,
          label: "Cloison BA13",
          source: "plans.pdf p.3",
          confidence_score: 0.91,
          note: "Zone cloisons",
        },
      ],
      suggested_decision: "keep_takeoff" as const,
      applied_decision: null,
      delta_absolute: 0,
      delta_percent: 0,
      is_exception: false,
      manual_link_count: 0,
      matched_by: "auto" as const,
      risk: null,
    },
  ],
  manual_link_candidates: [
    {
      item_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      designation: "Cloison BA13",
      quantity: 12,
      unit: "m2",
      source_file_name: "plans.pdf",
      source_page: 3,
      confidence_score: 0.91,
      evidence: "Zone cloisons",
    },
    {
      item_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      designation: "Reserve plafond",
      quantity: 1,
      unit: "u",
      source_file_name: "plans.pdf",
      source_page: 5,
      confidence_score: 0.74,
      evidence: "Reserve",
    },
  ],
  unused_takeoff_items: [
    {
      item_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      designation: "Reserve plafond",
      quantity: 1,
      unit: "u",
      source_file_name: "plans.pdf",
      source_page: 5,
      confidence_score: 0.74,
      evidence: "Reserve",
    },
  ],
  pagination: {
    page_size: 200,
    next_cursor: "cursor-2",
    total: 2,
  },
};

const DPGF_COMPARE_PAGE_2 = {
  ...DPGF_COMPARE_PAGE_1,
  rows: [
    {
      line_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
      line_label: "Peinture",
      dpgf: {
        estimate_item_id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
        title: "Peinture",
        description: null,
        quantity: 20,
        unit: "m2",
        source_page: 2,
        source_file_name: "dpgf.xlsx",
        position: 2,
      },
      linked_takeoff_items: [],
      dpgf_quantity: 20,
      takeoff_quantity: null,
      quantity_unit: "m2",
      matching_score: 0,
      confidence_score: 0.1,
      review_status: "unlinked" as const,
      proofs: [],
      suggested_decision: null,
      applied_decision: null,
      delta_absolute: null,
      delta_percent: null,
      is_exception: true,
      manual_link_count: 0,
      matched_by: null,
      risk: null,
    },
  ],
  pagination: {
    page_size: 200,
    next_cursor: null,
    total: 2,
  },
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
}

describe("takeoff client mapping rules wrappers", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("fails a silent GET after the shared read timeout with a retryable error", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((_path: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true }
        );
      })
    );
    vi.stubGlobal("fetch", fetchMock);

    const request = fetchTakeoffMappingRules();
    const assertion = expect(request).rejects.toMatchObject({
      status: 408,
      code: "TAKEOFF_REQUEST_TIMEOUT",
      retryable: true,
    });
    await vi.advanceTimersByTimeAsync(TAKEOFF_READ_REQUEST_TIMEOUT_MS);
    await assertion;
    vi.useRealTimers();
  });

  function reviewPacket() {
    const { rows, summary, pagination, ...shared } = DPGF_COMPARE_PAGE_1;
    const template = DPGF_COMPARE_PAGE_2.rows[0];
    const make = (i: number) => {
      const id = "77777777-7777-4777-8777-" + String(i).padStart(12, "0");
      return { ...template, line_id: id, dpgf: { ...template.dpgf, estimate_item_id: id } };
    };
    const counts = { ...summary, total_lines: 201 };
    const first = { ...pagination, total: 201, page_size: 200, next_cursor: "cursor-2" };
    return {
      ...shared, projection: "review", pages: [
        { rows: [...rows, ...Array.from({ length: 199 }, (_, i) => make(i))], summary: counts, pagination: first },
        { rows: [make(200)], summary: { ...counts, lines_without_proof: 1 }, pagination: { ...first, next_cursor: null } },
      ],
    };
  }

  it("accepts consecutive review pages or resumes on a single-page server", async () => {
    const { pages, projection, ...shared } = reviewPacket();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...shared, projection, pages } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...shared, projection, pages: [pages[0]] } }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...shared, ...pages[1] } }));
    vi.stubGlobal("fetch", fetchMock);
    const read = () => fetchAllTakeoffDpgfComparison(JOB_ID, { version_id: shared.version_id, page_size: 200 });
    const combined = { ...shared, ...pages[1], rows: [...pages[0].rows, ...pages[1].rows] };
    expect(await read()).toEqual(combined);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(await read()).toEqual(combined);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[2][0]).toContain("cursor=cursor-2");
    for (const [, options] of fetchMock.mock.calls) {
      expect(options.headers.Accept).toBe("application/vnd.mergeone.dpgf-review+json");
    }
  });

  it("rejects malformed or incomplete review sections before exposing any rows", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const fixture = reviewPacket();
    const [first, last] = fixture.pages;
    const bad = [
      { projection: "unknown" }, { pages: [] }, { pages: [last] }, { manual_link_candidates: [] },
      { pages: [first, { ...last, rows: [first.rows[1]] }] },
      { pages: [first, { ...last, pagination: { ...last.pagination, total: 202 } }] },
      { pages: [{ ...first, pagination: { ...first.pagination, next_cursor: null } }, last] },
      { pages: [first, { ...last, pagination: first.pagination }] },
      { pages: [{ ...first, rows: first.rows.slice(1) }, last] },
    ];
    for (const patch of bad) {
      fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...fixture, ...patch } }));
      await expect(fetchAllTakeoffDpgfComparison(JOB_ID, { version_id: fixture.version_id, page_size: 200 }))
        .rejects.toMatchObject({ status: 502, code: "TAKEOFF_INVALID_RESPONSE", retryable: false });
    }
    expect(fetchMock).toHaveBeenCalledTimes(bad.length);
  });

  it("fetches and merges all DPGF comparison pages via next_cursor", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          data: DPGF_COMPARE_PAGE_1,
        })
      )
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          data: DPGF_COMPARE_PAGE_2,
        })
      );
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchAllTakeoffDpgfComparison(JOB_ID, {
      version_id: DPGF_COMPARE_PAGE_1.version_id,
      mode: "lecture", page_size: 200,
    });

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      `/api/takeoff/jobs/${JOB_ID}/dpgf-compare?version_id=${encodeURIComponent(
        DPGF_COMPARE_PAGE_1.version_id
      )}&page_size=200&mode=lecture`,
      expect.objectContaining({
        method: "GET",
        credentials: "same-origin",
      })
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      `/api/takeoff/jobs/${JOB_ID}/dpgf-compare?version_id=${encodeURIComponent(
        DPGF_COMPARE_PAGE_1.version_id
      )}&cursor=${encodeURIComponent("cursor-2")}&page_size=200&mode=lecture`,
      expect.objectContaining({
        method: "GET",
        credentials: "same-origin",
      })
    );
    expect(result).toEqual({
      ...DPGF_COMPARE_PAGE_2,
      rows: [...DPGF_COMPARE_PAGE_1.rows, ...DPGF_COMPARE_PAGE_2.rows],
    });
  });

  it.each(["duplicate rows", "changed total", "incomplete rows", "repeated cursor"])("rejects %s across comparison pages without fetching again", async (malformation) => {
    const secondPage = structuredClone(DPGF_COMPARE_PAGE_2);
    if (malformation === "duplicate rows") secondPage.rows[0].line_id = DPGF_COMPARE_PAGE_1.rows[0].line_id;
    if (malformation === "duplicate rows") secondPage.rows[0].dpgf.estimate_item_id = secondPage.rows[0].line_id;
    if (malformation === "changed total") {
      secondPage.summary.total_lines = 3;
      secondPage.pagination.total = 3;
    }
    if (malformation === "incomplete rows") secondPage.rows = [];
    const data = malformation === "repeated cursor"
      ? { ...secondPage, pagination: { ...secondPage.pagination, next_cursor: DPGF_COMPARE_PAGE_1.pagination.next_cursor } }
      : secondPage;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: DPGF_COMPARE_PAGE_1 }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchAllTakeoffDpgfComparison(JOB_ID, { version_id: DPGF_COMPARE_PAGE_1.version_id }))
      .rejects.toMatchObject({ status: 502, code: "TAKEOFF_INVALID_RESPONSE", retryable: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("reads just the retained quantities, accepting a validated legacy page during a rolling update", async () => {
    const { job_id, version_id, view, pagination } = DPGF_COMPARE_PAGE_1;
    const rows = [{ line_id: DPGF_COMPARE_PAGE_1.rows[0].line_id, retained_quantity: 12 }];
    const compact = { projection: "quantities", job_id, version_id, view, pagination, rows };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: compact }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: DPGF_COMPARE_PAGE_2 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await fetchAllTakeoffDpgfQuantities(JOB_ID, version_id);
    expect(result.rows).toEqual([...rows, { line_id: DPGF_COMPARE_PAGE_2.rows[0].line_id, retained_quantity: null }]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [url, options] of fetchMock.mock.calls) {
      expect(url).toContain("&mode=lecture");
      expect(url).not.toContain("page_size");
      expect(options.headers.Accept).toBe("application/vnd.mergeone.dpgf-quantities+json");
    }
    expect(fetchMock.mock.calls[1][0]).toContain("&cursor=cursor-2&");
  });

  it("refuses an incoherent quantity page, including duplicates across pages", async () => {
    const { job_id, version_id, view, pagination } = DPGF_COMPARE_PAGE_1;
    const row = { line_id: DPGF_COMPARE_PAGE_1.rows[0].line_id, retained_quantity: 12 };
    const compact = { projection: "quantities", job_id, version_id, view, pagination, rows: [row] };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const invalid = { status: 502, code: "TAKEOFF_INVALID_RESPONSE", retryable: false };
    for (const change of [
      { job_id: version_id }, { version_id: job_id }, { view: "exceptions_only" },
      { rows: [] }, { rows: [row, row] }, { rows: [{ ...row, retained_quantity: -1 }] },
      { pagination: { ...pagination, next_cursor: null } }, { manual_link_candidates: [] }, { projection: "summary" },
    ]) {
      fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...compact, ...change } }));
      await expect(fetchAllTakeoffDpgfQuantities(JOB_ID, version_id)).rejects.toMatchObject(invalid);
    }
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, data: compact }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...compact, pagination: DPGF_COMPARE_PAGE_2.pagination } }));
    await expect(fetchAllTakeoffDpgfQuantities(JOB_ID, version_id)).rejects.toMatchObject(invalid);
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...DPGF_COMPARE_PAGE_1, manual_link_candidates: [] } }));
    await expect(fetchAllTakeoffDpgfQuantities(JOB_ID, version_id)).rejects.toMatchObject(invalid);
  });

  it("requests only the DPGF counters and still validates a full page from an older server", async () => {
    const { job_id, version_id, view, summary } = DPGF_COMPARE_PAGE_1;
    const compact = { projection: "summary", job_id, version_id, view, summary };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: compact }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: DPGF_COMPARE_PAGE_1 }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...DPGF_COMPARE_PAGE_1, manual_link_candidates: [] } }));
    vi.stubGlobal("fetch", fetchMock);
    const read = () => fetchTakeoffDpgfSummary(JOB_ID, { version_id, view });
    expect(await read()).toEqual(compact);
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("page_size=1&view=all"),
      expect.objectContaining({ headers: { Accept: "application/vnd.mergeone.dpgf-summary+json" } }));
    expect(await read()).toEqual(compact);
    await expect(read()).rejects.toMatchObject({ status: 502, code: "TAKEOFF_INVALID_RESPONSE" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("does not accept stale, malformed, or partial DPGF summaries", async () => {
    const { job_id, version_id, view, summary } = DPGF_COMPARE_PAGE_1;
    const compact = { projection: "summary", job_id, version_id, view, summary };
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    for (const change of [
      { job_id: version_id }, { version_id: job_id }, { view: "exceptions_only" },
      { summary: { ...summary, to_confirm: 100 } }, { rows: [] }, { projection: "unknown" }, { projection: undefined },
    ]) {
      fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, data: { ...compact, ...change } }));
      await expect(fetchTakeoffDpgfSummary(JOB_ID, { version_id, view }))
        .rejects.toMatchObject({ status: 502, code: "TAKEOFF_INVALID_RESPONSE", retryable: false });
    }
  });

  it.each(["quantities", "summary", "comparison", "evidence"])("keeps the caller abort signal for the %s read", async (read) => {
    const controller = new AbortController();
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetchMock);
    const query = { version_id: DPGF_COMPARE_PAGE_1.version_id };
    const pending = read === "quantities"
      ? fetchAllTakeoffDpgfQuantities(JOB_ID, query.version_id, { signal: controller.signal })
      : read === "summary"
      ? fetchTakeoffDpgfSummary(JOB_ID, { ...query, view: "all" }, { signal: controller.signal })
      : read === "comparison"
      ? fetchTakeoffDpgfComparison(JOB_ID, query, { signal: controller.signal })
      : fetchTakeoffLineEvidencePanel(JOB_ID, DPGF_COMPARE_PAGE_1.rows[0].line_id, query, { signal: controller.signal });
    const assertion = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
