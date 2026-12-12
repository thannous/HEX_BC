import { beforeEach, describe, expect, it, vi } from "vitest";
import { previewCreationCode } from "./actions";

const { auth, rpc } = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: auth }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

describe("Aperçu du code à la création", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue({ isTenantAdmin: true, tenantId: "company", supabase: { rpc } });
  });

  it("only uses the admin’s active company and returns the available code", async () => {
    rpc.mockResolvedValue({ data: {
      issuer: "XYZ", revision: 1, month: "2612", counters: {}, amendments: {}, options: null,
      codes: { "supplier:1": "ETOILE" },
    } });
    expect(await previewCreationCode("supplier", "Étoile")).toEqual({ code: "ETOILE2", automatic: false });
    expect(await previewCreationCode("customer", "Étoile")).toEqual({ code: "ETOILE", automatic: false });
    expect(rpc).toHaveBeenCalledWith("read_document_naming", { p_tenant_id: "company" });
  });

  it("does not read the register for non-admins", async () => {
    auth.mockResolvedValueOnce({ isTenantAdmin: false });
    expect(await previewCreationCode("project", "Orme")).toBeNull();
    expect(rpc).not.toHaveBeenCalled();
  });
});
