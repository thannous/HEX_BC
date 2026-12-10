import { describe, expect, it, vi } from "vitest";

import { readPlanCorrespondences } from "./user-correspondence-plan-server";

// The pens a new reading takes from the plan files' pages. Ways it could be wrong, written with it:
// - another company's rows, a withdrawn row or a network the reader does not know reach the reading;
// - a pen of one page or file is read on another;
// - a job without plan file asks the database at all.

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
