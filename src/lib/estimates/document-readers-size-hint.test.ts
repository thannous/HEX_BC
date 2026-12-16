import { beforeEach, describe, expect, it, vi } from "vitest";

// The readers of a document know the version before its items: each one must hand it over as the size hint,
// or a large estimate silently goes back to the paged read. Only that call is under test: what a reader makes
// of an empty estimate afterwards is not.
vi.mock("@/lib/estimates/read-all-items-server", () => ({
  readAllEstimateItems: vi.fn(async () => []),
  assertEstimateVersionUnchanged: vi.fn(async () => {}),
}));
vi.mock("@/lib/estimates/version-totals", () => ({ calculateEstimateV3SnapshotForItems: vi.fn() }));
vi.mock("@/lib/estimates/version-workflow-client-server", () => ({ getServiceRoleSupabaseClient: vi.fn() }));

import { readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { loadEstimateV3DocumentSource } from "@/lib/estimates/v3-document-server";
import { prepareEstimateV3FreezeArguments } from "@/lib/estimates/v3-snapshot-server";
import { loadEstimateSealSource } from "@/lib/estimates/version-lifecycle-repository";

const version = {
  id: "v1", tenant_id: "t1", calc_engine_version: 3, status: "draft", content_revision: 2032,
  estimate_projects: { user_id: "u1" },
};

function supabaseReturning(row: Record<string, unknown>) {
  const query = { select: () => query, eq: () => query, single: async () => ({ data: row, error: null }) };
  return { from: () => query } as never;
}

describe("the readers of an estimate document", () => {
  beforeEach(() => vi.mocked(readAllEstimateItems).mockClear());

  it.each([
    ["the print page and the exports", loadEstimateV3DocumentSource],
    ["the freeze before a PDF or an approval", prepareEstimateV3FreezeArguments],
    ["the seal", loadEstimateSealSource],
  ] as const)("hand the version just read to the item reader as its size hint: %s", async (_, load) => {
    await load({ supabase: supabaseReturning(version), tenantId: "t1", versionId: "v1" }).catch(() => undefined);
    expect(readAllEstimateItems).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      tenantId: "t1", versionId: "v1", sizeHint: expect.objectContaining({ content_revision: 2032 }),
    }));
    // A size hint only: never the observed revision that names a request's shared read.
    expect(vi.mocked(readAllEstimateItems).mock.calls[0][0]).not.toHaveProperty("revision");
  });
});
