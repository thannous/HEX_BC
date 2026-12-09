import { describe, expect, it, vi } from "vitest";

const LINE_ID = "00000000-0000-4000-8000-000000000001";

vi.mock("@/lib/estimates/read-all-items-server", () => ({
  readAllEstimateItems: vi.fn(async (input: { unreadableOfferChoiceIds?: Set<string> }) => {
    // The reader hands an unreadable stored choice over as null and names its line.
    input.unreadableOfferChoiceIds?.add(LINE_ID);
    return [{ id: LINE_ID, item_type: "line", offer_choice: null }];
  }),
  assertEstimateVersionUnchanged: vi.fn(async () => {}),
}));
vi.mock("@/lib/estimates/version-totals", () => ({ calculateEstimateV3SnapshotForItems: vi.fn() }));

import { loadEstimateV3DocumentSource } from "@/lib/estimates/v3-document-server";

function supabaseReturning(row: Record<string, unknown>) {
  const query = { select: () => query, eq: () => query, single: async () => ({ data: row, error: null }) };
  return { from: () => query } as never;
}

describe("loadEstimateV3DocumentSource", () => {
  it("hands over the lines whose offer choice the reader could not read", async () => {
    const source = await loadEstimateV3DocumentSource({
      supabase: supabaseReturning({ id: "v1", calc_engine_version: 3, status: "sent", estimate_projects: { user_id: "u1" } }),
      tenantId: "t1",
      versionId: "v1",
    });

    expect(source.frozen).toBe(true);
    expect(source.unreadableOfferChoiceIds).toEqual([LINE_ID]);
  });
});
