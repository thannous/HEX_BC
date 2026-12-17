import { describe, expect, it, vi } from "vitest";
import { getAuthenticatedContext } from "./server-context";
import { createLaborRole, updateLaborRole } from "./reference-data-server";

vi.mock("./server-context", () => ({
  getAuthenticatedContext: vi.fn(),
  getVersionAccessOrThrow: async () => ({ version: { status: "draft" }, project: { user_id: "owner" } }),
  assertDraftStatus: vi.fn(),
  assertDraftLockOwnedByCurrentUser: vi.fn(),
}));

function setup() {
  const query = {
    insert: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(),
    single: async () => ({ data: { id: "role" }, error: null }),
    maybeSingle: vi.fn().mockResolvedValue({ data: { id: "role" }, error: null }),
  };
  vi.mocked(getAuthenticatedContext).mockResolvedValue({
    tenantId: "tenant", userId: "owner", supabase: { from: () => query },
  } as never);
  return query;
}

describe("labor role activation", () => {
  it("keeps a new unpriced role inactive even on explicit activation", async () => {
    const query = setup();
    await createLaborRole("draft", { name: "Aide", position: 1, is_active: true });
    expect(query.insert).toHaveBeenCalledWith(expect.objectContaining({ hourly_rate_cents: 0, is_active: false }));
  });

  it("deactivates in the same update as the rate reset", async () => {
    const query = setup();
    await updateLaborRole("draft", "role", { hourly_rate_cents: 0, is_active: true });
    expect(query.update).toHaveBeenCalledWith({ hourly_rate_cents: 0, is_active: false });
  });

  it("refuses activation when a concurrent draft has reset the rate", async () => {
    const query = setup();
    query.maybeSingle.mockResolvedValue({ data: null, error: null });
    await expect(updateLaborRole("draft", "role", { is_active: true })).rejects.toThrow(/Activation impossible/);
    expect(query.gt).toHaveBeenCalledWith("hourly_rate_cents", 0);
  });
});
