import { beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_ROLES } from "@/lib/auth/role-policy";
import { saveRoles } from "./actions";

const { auth, rpc, refresh } = vi.hoisted(() => ({ auth: vi.fn(), rpc: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/auth/tenant-context", () => ({ getFreshAuthenticatedTenantContext: auth }));
vi.mock("next/cache", () => ({ revalidatePath: refresh }));

const changes = { ...DEFAULT_ROLES, engineer: { ...DEFAULT_ROLES.engineer, name: "Études" } };

beforeEach(() => {
  vi.clearAllMocks();
  auth.mockResolvedValue({ tenantRole: "admin", tenantId: "atelier", supabase: { rpc } });
});

it("refuses a switched tenant and any actor other than the administrator before persisting", async () => {
  expect((await saveRoles("autre", 0, changes)).error).toBeTruthy();
  auth.mockResolvedValue({ tenantRole: "director", tenantId: "atelier", supabase: { rpc } });
  expect((await saveRoles("atelier", 0, changes)).error).toBeTruthy();
  expect(rpc).not.toHaveBeenCalled();
});

it("preserves newer decisions if another administrator saved first", async () => {
  rpc.mockResolvedValue({ error: { code: "40001" }, data: null });
  expect((await saveRoles("atelier", 3, changes)).error).toContain("Un autre administrateur");
  expect(refresh).not.toHaveBeenCalled();
});

it("revalidates the dashboard only after the next revision is confirmed", async () => {
  rpc.mockResolvedValue({ error: null, data: 4 });
  expect((await saveRoles("atelier", 3, changes)).error).toBeNull();
  expect(rpc).toHaveBeenCalledWith("save_role_policy", { p_tenant_id: "atelier", p_revision: 3, p_roles: changes });
  expect(refresh).toHaveBeenCalledWith("/dashboard", "layout");
});
