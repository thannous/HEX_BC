import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/takeoff/feature-flags", () => ({ assertTakeoffEnabled: vi.fn() }));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { assertTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { TAKEOFF_ITEMS_SELECT } from "@/lib/takeoff/job-read-server";
import { compareTakeoffJobs } from "@/lib/takeoff/job-compare-server";
import {
  authenticatedContext,
  createSupabaseFake,
  filterValue,
  M3_JOB_ID,
  M3_TENANT_ID,
  takeoffItemRow,
  takeoffJobRow,
  type SupabaseFake,
} from "@/lib/takeoff/metre-m3.test-utils";

const OTHER_JOB_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function useFake(fake: SupabaseFake) {
  vi.mocked(getAuthenticatedContext).mockResolvedValue(authenticatedContext(fake) as never);
}

function createComparisonFake(otherJob: Record<string, unknown> | null = {}) {
  return createSupabaseFake({
    tables: {
      takeoff_jobs: (query) => ({
        data: filterValue(query, "id") === M3_JOB_ID
          ? takeoffJobRow()
          : otherJob === null ? null : takeoffJobRow({ id: OTHER_JOB_ID, ...otherJob }),
        error: null,
      }),
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertTakeoffEnabled).mockResolvedValue(undefined);
});

describe("takeoff job comparison boundary", () => {
  it.each([
    { estimate_version_id: OTHER_JOB_ID },
    { source_file_name: "Plan R-1.pdf" },
    { source_file_name: null },
    { plan_set_id: OTHER_JOB_ID },
  ])("checks version and durable document identity before loading items (%j)", async (other) => {
    const fake = createComparisonFake(other);
    useFake(fake);
    await expect(compareTakeoffJobs(M3_JOB_ID, { with: OTHER_JOB_ID }))
      .rejects.toMatchObject({ status: 409, code: "CONFLICT" });
    expect(fake.tablesTouched).toEqual(["takeoff_jobs", "takeoff_jobs"]);
    expect(fake.rpcCalls).toEqual([]);
  });

  it("requires both jobs to be accessible in the active tenant", async () => {
    const fake = createComparisonFake(null);
    useFake(fake);
    await expect(compareTakeoffJobs(M3_JOB_ID, { with: OTHER_JOB_ID }))
      .rejects.toMatchObject({ status: 404 });
    expect(fake.tablesTouched).toEqual(["takeoff_jobs", "takeoff_jobs"]);
    expect(fake.rpcCalls).toEqual([]);
    for (const query of fake.queries) expect(filterValue(query, "tenant_id")).toBe(M3_TENANT_ID);
  });

  it("does not read either job's items when takeoff access is denied", async () => {
    const fake = createComparisonFake();
    useFake(fake);
    vi.mocked(assertTakeoffEnabled).mockRejectedValueOnce(new Error("Access denied"));
    await expect(compareTakeoffJobs(M3_JOB_ID, { with: OTHER_JOB_ID })).rejects.toThrow("Access denied");
    expect(fake.tablesTouched).toEqual([]);
    expect(fake.rpcCalls).toEqual([]);
  });

  it("compares both complete chronological RPC reads, including a change after the first 1000 items", async () => {
    const fake = createComparisonFake();
    const offsets = new Map<string, number[]>();
    const client = createClient("http://localhost:54321", "fictional-test-key", {
      global: { fetch: async (url, init) => {
        const request = new Request(url, init);
        const { pathname, searchParams } = new URL(request.url);
        expect(pathname).toBe("/rest/v1/rpc/read_takeoff_apply_items");
        expect(request.method).toBe("POST");
        const args = await request.json();
        expect(args).toEqual({ p_tenant_id: M3_TENANT_ID, p_job_id: expect.any(String) });
        expect([M3_JOB_ID, OTHER_JOB_ID]).toContain(args.p_job_id);
        expect(request.headers.get("prefer")).toContain("count=exact");
        expect(searchParams.get("select")).toBe(TAKEOFF_ITEMS_SELECT.replaceAll(" ", ""));
        expect(searchParams.get("order")).toBe("created_at.asc,id.asc");
        expect(searchParams.get("limit")).toBe("1000");
        const start = Number(searchParams.get("offset"));
        const reads = offsets.get(args.p_job_id) ?? [];
        reads.push(start);
        offsets.set(args.p_job_id, reads);
        const total = 1001;
        const end = Math.min(start + 1000, total);
        const rows = Array.from({ length: end - start }, (_, offset) => {
          const index = start + offset;
          return takeoffItemRow({
            id: `77777777-7777-4777-8777-${String(index).padStart(12, "0")}`,
            designation: `Tube cuivre ${index}`,
            quantity: index === 1000 && args.p_job_id === OTHER_JOB_ID ? 19 : 12.5,
          });
        });
        return Response.json(rows, { headers: { "content-range": `${start}-${end - 1}/${total}` } });
      } },
    });
    const ctx = authenticatedContext(fake);
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      ...ctx, supabase: { ...ctx.supabase, rpc: client.rpc.bind(client) },
    } as never);

    const response = await compareTakeoffJobs(M3_JOB_ID, { with: OTHER_JOB_ID });

    expect(response.summary).toEqual({ added: 0, removed: 0, changed: 1, unchanged: 1000, total_base: 1001, total_other: 1001 });
    expect(response.changed[0]).toMatchObject({
      base_item: { designation: "Tube cuivre 1000", quantity: 12.5 },
      other_item: { designation: "Tube cuivre 1000", quantity: 19 },
    });
    expect(offsets.get(M3_JOB_ID)).toEqual([0, 1000]);
    expect(offsets.get(OTHER_JOB_ID)).toEqual([0, 1000]);
    expect(fake.tablesTouched).toEqual(["takeoff_jobs", "takeoff_jobs"]);
    for (const query of fake.queries) expect(filterValue(query, "tenant_id")).toBe(M3_TENANT_ID);
  });
});
