import { afterEach, describe, expect, it, vi } from "vitest";
import { JOB_REVIEW_MEDIA_TYPE } from "@/lib/takeoff/job-response-contracts";
import { fetchTakeoffReview, fetchTakeoffJob, fetchTakeoffJobCompare, fetchTakeoffRiskRadar, listTakeoffJobs } from "@/lib/takeoff/client";
import { appliedJobFixture, takeoffItemFixture, JOB_ID, VERSION_ID, OTHER_ID, LINE_ID, NOW } from "@/lib/takeoff/response-contracts.test-fixtures";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("validated takeoff client responses", () => {
  it.each(["detail", "review", "list", "compare", "radar"])("retains caller cancellation for %s", async (read) => {
    const controller = new AbortController();
    const fetch = vi.fn((_url: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));
    vi.stubGlobal("fetch", fetch);
    const signal = controller.signal;
    const request = read === "detail" ? fetchTakeoffJob(JOB_ID, { signal })
      : read === "review" ? fetchTakeoffReview(JOB_ID, { signal })
      : read === "list" ? listTakeoffJobs({}, { signal })
      : read === "compare" ? fetchTakeoffJobCompare(JOB_ID, { withJobId: OTHER_ID, signal })
      : fetchTakeoffRiskRadar(JOB_ID, { version_id: VERSION_ID }, { signal });
    const assertion = expect(request).rejects.toMatchObject({ name: "AbortError" });
    controller.abort();
    await assertion;
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("complete review on servers of either version", () => {
  const job = appliedJobFixture();
  const result = { warnings: ["À vérifier"], confidence: 0.8, tables: [], provider_meta: { source: "fixture" } };
  const full = { ...result, id: JOB_ID, extracted_json: { private: "raw" }, raw_response: null, cost_cents: 0, token_count: 0,
    duration_ms: 0, created_at: NOW, updated_at: NOW };
  const page = (offset: number, id = offset ? LINE_ID : OTHER_ID, total = 2) => ({
    data: [takeoffItemFixture({ id })], pagination: { offset, total, limit: 200 },
  });
  const reply = (data: unknown) => Response.json({ ok: true, data });

  it("never retries an unexpectedly empty first page with the old review warnings", async () => {
    const current = page(0, LINE_ID, 1);
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({ projection: "review", job, result, pages: [{ ...current, data: [] }] }))
      .mockResolvedValueOnce(reply({ projection: "review", job, result: { ...result, warnings: ["Plan remplacé"] }, pages: [current] }));
    vi.stubGlobal("fetch", fetch);
    await expect(fetchTakeoffReview(JOB_ID)).rejects.toThrow("Lignes du job incomplètes");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("accepts a genuinely empty job", async () => {
    const items = { ...page(0, LINE_ID, 0), data: [] };
    const fetch = vi.fn().mockResolvedValueOnce(reply({ projection: "review", job, result: null, pages: [items] }));
    vi.stubGlobal("fetch", fetch);
    await expect(fetchTakeoffReview(JOB_ID)).resolves.toMatchObject({ result: null, items });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("uses each page of a group and resumes after its last row", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({ projection: "review", job, result, pages: [page(0, LINE_ID, 3), page(1, OTHER_ID, 3)] }))
      .mockResolvedValueOnce(reply({ projection: "review-items", job_id: JOB_ID, pages: [page(2, VERSION_ID, 3)] }));
    vi.stubGlobal("fetch", fetch);
    const review = await fetchTakeoffReview(JOB_ID);
    expect(review.items.data.map(item => item.id)).toEqual([LINE_ID, OTHER_ID, VERSION_ID]);
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining("items_offset=2"), expect.anything());
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    page(1, LINE_ID, 3), page(0, LINE_ID), page(1, OTHER_ID), { ...page(1), data: [] },
  ])("rejects inconsistent pages in one group %#", async invalid => {
    const fetch = vi.fn().mockResolvedValueOnce(reply({ projection: "review", job, result, pages: [page(0), invalid] }));
    vi.stubGlobal("fetch", fetch);
    await expect(fetchTakeoffReview(JOB_ID)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(["old", "new", "mixed"])("collects exactly the same live rows on a %s deployment", async (version) => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply(version === "old" ? { job, result: full, items: page(0) }
        : { projection: "review", job, result, pages: [page(0)] }))
      .mockResolvedValueOnce(reply(version !== "new" ? { job, result: full, items: page(1) }
        : { projection: "review-items", job_id: JOB_ID, pages: [page(1)] }));
    vi.stubGlobal("fetch", fetch);
    const review = await fetchTakeoffReview(JOB_ID);
    expect(review.result).toEqual(result);
    expect(review.items.data.map(item => item.id)).toEqual([OTHER_ID, LINE_ID]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining("items_offset=1"), expect.objectContaining({
      headers: { Accept: JOB_REVIEW_MEDIA_TYPE },
    }));
  });

  it.each([
    { job_id: OTHER_ID, items: page(1) },
    { job_id: JOB_ID, items: page(1, OTHER_ID) },
    { job_id: JOB_ID, items: page(1, LINE_ID, 3) },
    { job_id: JOB_ID, items: page(0) },
    { job_id: JOB_ID, items: { ...page(1), data: [] } },
    { projection: "review", job, result, items: page(1) },
    { projection: "bad", job, result: full, items: page(1) },
  ])("rejects a stale, incomplete or misidentified continuation %#", async partial => {
    const { items, ...header } = partial;
    const fetch = vi.fn()
      .mockResolvedValueOnce(reply({ projection: "review", job, result, pages: [page(0)] }))
      .mockResolvedValueOnce(reply({ projection: "review-items", ...header, pages: [items] }));
    vi.stubGlobal("fetch", fetch);
    await expect(fetchTakeoffReview(JOB_ID)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
