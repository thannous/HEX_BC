import { beforeEach, expect, it, vi } from "vitest";

import { readFoCoefficientSettings, saveFoCoefficientSettings } from "./fo-coefficients";

const auth = vi.hoisted(() => ({ current: vi.fn(), fresh: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedTenantContext: auth.current,
  getFreshAuthenticatedTenantContext: auth.fresh,
}));

const owner = { tenantId: "company", userId: "member" };
const cell = { supplyTypeId: "00000000-0000-4000-8000-000000000001", scope: "personal" as const, coefficient: 1.2 };

beforeEach(() => {
  vi.resetAllMocks();
  const context = { ...owner, isTenantAdmin: false, supabase: { from: auth.from } };
  auth.fresh.mockResolvedValue(context);
  auth.current.mockResolvedValue(context);
});

it.each([{ ...owner, tenantId: "other" }, { ...owner, userId: "other" }])(
  "rejects a stale read or write before accessing any cells (%j)", async (other) => {
    await expect(readFoCoefficientSettings(other)).rejects.toThrow("Rechargez la page.");
    await expect(saveFoCoefficientSettings([cell], other)).rejects.toThrow("Rechargez la page.");
    expect(auth.fresh).toHaveBeenCalledOnce();
    expect(auth.current).toHaveBeenCalledOnce();
    expect(auth.from).not.toHaveBeenCalled();
  },
);

it("uses the authenticated role even when the caller says they are an administrator", async () => {
  const stale = { ...owner, isAdmin: true };
  await expect(saveFoCoefficientSettings([{ ...cell, scope: "company" }], stale)).rejects.toThrow("administrateurs");
  expect(auth.from).not.toHaveBeenCalled();
});

it("invites a retry when a kit is being edited during a family change", async () => {
  auth.current.mockResolvedValue({ ...owner, isTenantAdmin: true, supabase: { from: auth.from } });
  auth.from.mockReturnValueOnce({
    select: () => ({ eq: () => ({ in: async () => ({ data: [{ id: cell.supplyTypeId }] }) }) }),
  }).mockReturnValueOnce({
    update: () => ({ eq: () => ({ eq: async () => ({ error: { code: "40001" } }) }) }),
  });
  await expect(saveFoCoefficientSettings([{ ...cell, scope: "company" }], owner))
    .rejects.toThrow("Une modification de prix ou d’ouvrage est en cours. Réessayez.");
});
