import { expect, it, vi } from "vitest";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { createSupabaseFake, servedRows } from "./metre-m3.test-utils";
import type { AuthenticatedTakeoffContext } from "./job-read-server";
import { retainedSurfaceLabels } from "./retained-surface-labels-server";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
const report = new Map([["surface", { pageId: "page", net_m2: 94, revision: 1 }]]);
const row = { id: "poste", designation: "Sol", updated_at: "t1", quantity: 94, revision: "1",
  tenant_id: "tenant", job_id: "job", is_excluded: false, geometry_id: "surface", page_id: "page",
  "metadata->surface_deductions->>geometry_id": "surface" };

async function read(first: typeof row, last: typeof row) {
  let memberReads = 0;
  const member = createSupabaseFake({ tables: { takeoff_items: (query) => servedRows([memberReads++ ? last : first], query) } });
  const strict = createSupabaseFake({ tables: { bindings: (q) => servedRows([{ geometry_id: "surface", contribution_id: "poste" }], q) } });
  const rpc = vi.fn(() => strict.client.from("bindings").select("*", { count: "exact" }));
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
  const context = { supabase: member.client, tenantId: "tenant" } as unknown as AuthenticatedTakeoffContext;
  return { labels: await retainedSurfaceLabels(context, "job", report), rpc };
}

it("qualifies the same retained geometry and net quantity through the member's session", async () => {
  expect((await read(row, row)).labels.get("surface")).toBe("Sol");
});

it("omits a relinked, edited or newly hidden contribution throughout the read", async () => {
  const newer = { ...row, revision: "2", quantity: 86, updated_at: "t2" };
  const alreadyRelinked = await read(newer, newer);
  expect(alreadyRelinked.labels.size).toBe(0);
  expect(alreadyRelinked.rpc).not.toHaveBeenCalled();
  for (const changed of [newer, { ...row, quantity: 86 }, { ...row, updated_at: "t2" }, { ...row, is_excluded: true }]) {
    expect((await read(row, changed)).labels.size).toBe(0);
  }
});
