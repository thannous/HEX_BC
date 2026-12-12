import { beforeEach, describe, expect, it, vi } from "vitest";
import { previewCreationCode, saveSheetCode, readCategoryCodes } from "./actions";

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

const tenantId = "a9370000-0000-4000-8000-000000000101";
const edit = { tenantId, kind: "project", id: "a9370000-0000-4000-8000-000000000202", revision: 6, code: "sa-26" };

describe("Enregistrement depuis une fiche", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.mockResolvedValue({ isTenantAdmin: true, tenantId, supabase: { rpc } });
  });

  it("passes only the selected code and the observed revision", async () => {
    rpc.mockResolvedValueOnce({ data: 7 });
    expect(await saveSheetCode(edit)).toEqual({ revision: 7 });
    expect(rpc).toHaveBeenCalledWith("save_document_naming", {
      p_tenant_id: tenantId, p_revision: 6, p_issuer: "", p_options: { codeOnly: true },
      p_codes: { ["project:" + edit.id]: "SA-26" },
    });
  });
  it("rejects foreign tenants, non-admins, invalid codes and extra settings", async () => {
    expect(await readCategoryCodes("another", "project")).toBeNull();
    auth.mockResolvedValueOnce({ isTenantAdmin: false, tenantId });
    expect(await saveSheetCode(edit)).toHaveProperty("error");
    for (const change of [{ code: "FG" }, { code: "a/b" }, { issuer: "XYZ" }, { tenantId: edit.id }]) {
      expect(await saveSheetCode({ ...edit, ...change })).toHaveProperty("error");
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it("reports duplicates and stale edits without retrying", async () => {
    rpc.mockResolvedValueOnce({ error: { code: "23505" } }).mockResolvedValueOnce({ error: { code: "40001" } });
    expect((await saveSheetCode(edit)).error).toMatch(/déjà attribué/);
    expect((await saveSheetCode(edit)).error).toMatch(/changé/);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
