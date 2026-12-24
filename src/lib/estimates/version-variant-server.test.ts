import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/estimates/server-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/estimates/server-context")>()),
  getAuthenticatedContext: vi.fn(async () => ({ supabase: { rpc }, tenantId: "tenant", userId: "user", tenantRole: "admin" })),
  getVersionAccessOrThrow: vi.fn(async () => ({ version: {}, project: { is_archived: false } })),
}));

import { createEstimateVariant, duplicateEstimateVersion } from "@/lib/estimates/version-variant-server";

const VERSION_ID = "a1000000-0000-4000-8000-000000000001";

describe("copying an estimate on the former engine", () => {
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockResolvedValue({ data: null, error: { code: "55000", message: "ESTIMATE_ENGINE_READ_ONLY" } });
  });

  it.each([
    ["duplicate", duplicateEstimateVersion],
    ["variant", createEstimateVariant],
  ])("tells the user the estimate stays readable and how to take its lines up again (%s)", async (_, copy) => {
    await expect(copy(VERSION_ID)).rejects.toMatchObject({
      status: 409,
      code: "ESTIMATE_ENGINE_READ_ONLY",
      message: expect.stringMatching(/reste consultable, mais ne peut plus être dupliqué.*Importer depuis un autre devis/),
    });
  });

  it("keeps the general message for any other failure", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    await expect(duplicateEstimateVersion(VERSION_ID)).rejects.toMatchObject({
      message: "Impossible de dupliquer le chiffrage.",
    });
  });
});
