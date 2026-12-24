import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createSupabaseFake, servedRows, type FakeTableHandler } from "@/lib/takeoff/metre-m3.test-utils";

import { keptPensOfJob, readPlanCorrespondences } from "./user-correspondence-plan-server";

// The pens a new reading takes from the plan files' pages. Ways it could be wrong, written with it:
// - another company's rows, a withdrawn row or a network the reader does not know reach the reading;
// - a pen of one page or file is read on another;
// - a job without plan file asks the database at all;
// - « Ce n'est pas du tuyau » is forgotten, and the same question comes back at every reading;
// - a database without its view yet also forgets the networks.

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));

const PLAN_A = "c2000000-0000-4000-8000-000000000001";
const PLAN_B = "c2000000-0000-4000-8000-000000000002";
const BLUE = "c:#0000ff|w:0.7|d:";
const RED = "c:#e00000|w:0.7|d:";

function client(rows: unknown[]) {
  const filters: Array<[string, unknown]> = [];
  const from = vi.fn(() => {
    const chain: Record<string, unknown> = {
      select: () => chain,
      eq: (column: string, value: unknown) => { filters.push([column, value]); return chain; },
      in: (column: string, value: unknown) => { filters.push([column, value]); return chain; },
      is: (column: string, value: unknown) => { filters.push([column, value]); return chain; },
      then: (resolve: (value: unknown) => void) => resolve({ data: rows, error: null, count: rows.length }),
    };
    return chain;
  });
  return { supabase: { from } as never, from, filters };
}

describe("readPlanCorrespondences", () => {
  it("reads the company's kept pens of the given plan files, by file, page and pen", async () => {
    const { supabase, filters } = client([
      { id: "1", plan_file_id: PLAN_A, source_page: 1, group_id: BLUE, network: "EF" },
      { id: "2", plan_file_id: PLAN_A, source_page: 2, group_id: BLUE, network: "ECS" },
      { id: "3", plan_file_id: PLAN_B, source_page: 1, group_id: RED, network: "EU" },
      { id: "4", plan_file_id: PLAN_B, source_page: 1, group_id: BLUE, network: "EAU" },
    ]);
    const read = await readPlanCorrespondences(supabase, "tenant-fixture", [PLAN_A, PLAN_B]);
    expect(filters).toEqual([["tenant_id", "tenant-fixture"], ["plan_file_id", [PLAN_A, PLAN_B]], ["removed_at", null]]);
    expect(read.get(PLAN_A)?.get(1)).toEqual(new Map([[BLUE, "EF"]]));
    expect(read.get(PLAN_A)?.get(2)).toEqual(new Map([[BLUE, "ECS"]]));
    // A network outside the reader's vocabulary is left out.
    expect(read.get(PLAN_B)?.get(1)).toEqual(new Map([[RED, "EU"]]));
  });

  it("asks nothing for a job without plan file", async () => {
    const { supabase, from } = client([]);
    expect((await readPlanCorrespondences(supabase, "tenant-fixture", [])).size).toBe(0);
    expect(from).not.toHaveBeenCalled();
  });
});

describe("keptPensOfJob", () => {
  const id = (n: number) => `c4000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const [TENANT, JOB, PLAN, OTHER] = [1, 2, 3, 4].map(id);
  const MAGENTA = "c:#c000c0|w:0.5|d:";
  const row = (n: number, group_id: string, over: Record<string, unknown> = {}) => ({ id: id(100 + n), tenant_id: TENANT, plan_file_id: PLAN, source_page: 1, group_id, removed_at: null, ...over });
  const source = { originalPdfSources: [{ document: { kind: "plan_file", plan_file_id: PLAN } }] } as never;

  let logged: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { logged = vi.spyOn(console, "error").mockImplementation(() => {}); });
  afterEach(() => { logged.mockRestore(); });

  async function read(networks: FakeTableHandler, dismissals: FakeTableHandler) {
    const fake = createSupabaseFake({ tables: { takeoff_vector_correspondences: networks, takeoff_vector_dismissals: dismissals } });
    const { correspondences } = await keptPensOfJob(fake.client as never, { id: JOB, tenant_id: TENANT }, source);
    return correspondences && [...correspondences].map(([plan, pages]) => [plan, [...pages].map(([page, pens]) => [page, Object.fromEntries(pens)])]);
  }
  const rows = (...all: Array<Record<string, unknown>>): FakeTableHandler => (query) => servedRows(all, query);

  it("gives a new reading the networks and the « pas du tuyau » of its plan's pages", async () => {
    expect(await read(
      rows(row(1, BLUE, { network: "EF" }), row(2, BLUE, { network: "EU", source_page: 2, removed_at: "2026-12-01T08:00:00Z" })),
      rows(row(3, MAGENTA), row(4, MAGENTA, { source_page: 2 }), row(5, BLUE, { source_page: 2, removed_at: "2026-12-01T08:00:00Z" }),
        row(6, MAGENTA, { plan_file_id: OTHER }), row(7, BLUE, { tenant_id: OTHER, source_page: 3 })),
    )).toEqual([[PLAN, [[1, { [BLUE]: "EF", [MAGENTA]: "autre" }], [2, { [MAGENTA]: "autre" }]]]]);
    expect(logged).not.toHaveBeenCalled();
  });

  it("keeps the networks when the « pas du tuyau » cannot be read, and says so", async () => {
    expect(await read(rows(row(1, BLUE, { network: "EF" })), () => ({ data: null, error: { code: "PGRST205", message: "Could not find the table" } })))
      .toEqual([[PLAN, [[1, { [BLUE]: "EF" }]]]]);
    expect(logged).toHaveBeenCalledWith("takeoff.vector.dismissals_unread", expect.objectContaining({ job_id: JOB, tenant_id: TENANT }));
  });
});
