import { describe, expect, it, vi } from "vitest";
import { DEFAULT_ROLES, allows, changes, inScope, nameIssue, withScope } from "./role-policy";
import { policySchema, readRolePolicy, roleAllows } from "./role-policy-server";
import type { ServerSupabaseClient } from "./tenant-context";

function client(data: unknown, code?: string) {
  return { rpc: vi.fn().mockResolvedValue({ data, error: code ? { code } : null }) } as unknown as ServerSupabaseClient;
}

describe("Permissions des affaires", () => {
  it("denies missing or unrecognised roles without breaking navigation", () => {
    expect(allows(null, "assign")).toBe(false);
    expect(allows({ tenant_role: "member" as never }, "assign")).toBe(false);
  });

  it("keeps stable profile IDs and separates assignment from membership management", () => {
    const roles = structuredClone(DEFAULT_ROLES);
    roles.director.name = "Responsable études";
    roles.director.assign = true;
    roles.admin.assign = false;
    expect(policySchema.safeParse(roles).success).toBe(true);
    expect(allows({ tenant_role: "director", rolePolicy: roles }, "assign")).toBe(true);
    expect(allows({ tenant_role: "admin", rolePolicy: roles }, "assign")).toBe(false);
    expect(changes(DEFAULT_ROLES, roles)).toContain("Directeur → Responsable études");
    expect(DEFAULT_ROLES.director.name).toBe("Directeur");
  });

  it("narrows edit scope and withdraws incompatible actions without silently restoring them", () => {
    const own = withScope("admin", DEFAULT_ROLES.admin, "own");
    expect(own).toMatchObject({ edit: "own", assign: false, approve: false });
    expect(inScope(own.edit, false)).toBe(false);
    const none = withScope("admin", own, "none");
    expect(none).toMatchObject({ edit: "none", send: false, dossier: false, remove: false, create: false });
    expect(withScope("admin", none, "all").send).toBe(false);
    expect(policySchema.safeParse({ ...DEFAULT_ROLES, admin: none }).success).toBe(true);
  });

  it("rejects duplicate names, hidden characters and unsupported grants", () => {
    const roles = structuredClone(DEFAULT_ROLES);
    roles.viewer.name = "  INGÉNIEUR ";
    expect(nameIssue(roles)).not.toBeNull();
    roles.viewer.name = "Équipe\u200b";
    expect(policySchema.safeParse(roles).success).toBe(false);
    for (const patch of [{ send: true }, { open: "all" }, { edit: "all" }, { approve: true }, { administrator: true }]) {
      expect(policySchema.safeParse({ ...DEFAULT_ROLES, viewer: { ...DEFAULT_ROLES.viewer, ...patch } }).success).toBe(false);
    }
  });

  it("keeps a pre-migration preview distinct from an installed organisation with no changes", async () => {
    expect(await readRolePolicy(client(null, "PGRST202"), "atelier")).toMatchObject({ revision: 0, installed: false });
    expect(await readRolePolicy(client(null), "atelier")).toMatchObject({ revision: 0, installed: true });
    await expect(readRolePolicy(client(null, "42501"), "atelier")).rejects.toThrow();
    await expect(readRolePolicy(client({ revision: 4, roles: {} }), "atelier")).rejects.toThrow();
  });

  it("reads a revoked right with the authenticated organisation and role", async () => {
    const roles = structuredClone(DEFAULT_ROLES);
    roles.engineer.send = false;
    const supabase = client({ revision: 3, roles });
    expect(await roleAllows({ supabase, tenantId: "atelier", tenantRole: "engineer" }, "send")).toBe(false);
    expect(supabase.rpc).toHaveBeenCalledWith("read_role_policy", { p_tenant_id: "atelier" });
  });
});
