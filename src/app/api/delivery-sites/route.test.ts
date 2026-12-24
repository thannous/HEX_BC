import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

import { POST } from "@/app/api/delivery-sites/route";
import { createFakeSupabase, fakeMembership } from "@/lib/material-requests/server.test-utils";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Failure modes: deleting a chantier loses its draft orders; a chantier an order names is reported as an error or as
 * deleted; a member who may not write one is told it worked; a chantier of another company is reached.
 */

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_TENANT_ID = "44444444-4444-4444-8444-444444444444";
const USED = "22222222-2222-4222-8222-222222222221";
const UNUSED = "22222222-2222-4222-8222-222222222222";
const ELSEWHERE = "22222222-2222-4222-8222-222222222223";
const ARCHIVED = "22222222-2222-4222-8222-222222222224";

function openCompany(role: "admin" | "engineer" | "viewer", foreignKeyCode = "23503") {
  const fake = createFakeSupabase({
    userId: USER_ID,
    tables: {
      tenant_memberships: [
        { ...fakeMembership(USER_ID, OTHER_TENANT_ID, "admin"), id: "membership-other", is_default: false },
        { ...fakeMembership(USER_ID, TENANT_ID, "admin"), role },
      ],
      delivery_sites: [
        { id: USED, tenant_id: TENANT_ID, name: "Résidence des Tilleuls", is_active: true },
        { id: UNUSED, tenant_id: TENANT_ID, name: "Dépôt fictif", is_active: true },
        { id: ELSEWHERE, tenant_id: OTHER_TENANT_ID, name: "Chantier d'ailleurs", is_active: true },
        { id: ARCHIVED, tenant_id: TENANT_ID, name: "École des Lilas", is_active: false },
      ],
      purchase_orders: [
        { id: "draft-1", tenant_id: TENANT_ID, delivery_site_id: USED, status: "draft" },
        { id: "draft-2", tenant_id: TENANT_ID, delivery_site_id: USED, status: "draft" },
        { id: "sent", tenant_id: TENANT_ID, delivery_site_id: USED, status: "sent" },
      ],
    },
    // purchase_orders.delivery_site_id, on delete restrict: it sees every order, readable by the member or not.
    refuseDelete: (table, rows, tables) =>
      table === "delivery_sites" && tables.purchase_orders.some((order) => rows.some((site) => site.id === order.delivery_site_id))
        ? { code: foreignKeyCode, message: "violates foreign key constraint" }
        : false,
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
  return fake;
}

function post(action: string, id: string) {
  return POST(new Request("http://localhost/api/delivery-sites", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action, id }),
  }));
}

describe("/api/delivery-sites", () => {
  beforeEach(() => vi.clearAllMocks());

  // 23001: the code PostgreSQL 18 gives to ON DELETE RESTRICT.
  it.each(["23503", "23001"])("archives a chantier an order names and keeps every order, drafts included (%s)", async (code) => {
    const { tables, writes, reads } = openCompany("admin", code);

    const response = await post("delete", USED);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id: USED, mode: "archived" });
    expect(tables.delivery_sites.find((site) => site.id === USED)).toMatchObject({ is_active: false });
    expect(tables.purchase_orders.map((order) => order.id)).toEqual(["draft-1", "draft-2", "sent"]);
    expect(writes).toEqual([{ table: "delivery_sites", operation: "update", values: { is_active: false }, ids: [USED] }]);
    // The answer does not depend on the orders the member can read.
    expect(reads).not.toContain("purchase_orders");
  });

  it("deletes a chantier no order names", async () => {
    const { tables } = openCompany("admin");

    const response = await post("delete", UNUSED);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id: UNUSED, mode: "deleted" });
    expect(tables.delivery_sites.map((site) => site.id)).toEqual([USED, ELSEWHERE, ARCHIVED]);
  });

  // UNUSED: its last order went away while the member was answering « Archiver ? ».
  it.each([USED, UNUSED])("only archives when asked to archive, whatever the orders (%s)", async (id) => {
    const { tables, writes } = openCompany("admin");

    const response = await post("archive", id);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id, mode: "archived" });
    expect(tables.delivery_sites.find((site) => site.id === id)).toMatchObject({ is_active: false });
    expect(writes).toEqual([{ table: "delivery_sites", operation: "update", values: { is_active: false }, ids: [id] }]);
  });

  it("restores an archived chantier", async () => {
    const { tables } = openCompany("admin");

    const response = await post("restore", ARCHIVED);

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ id: ARCHIVED, mode: "restored" });
    expect(tables.delivery_sites.find((site) => site.id === ARCHIVED)).toMatchObject({ is_active: true });
  });

  it.each(["engineer", "viewer"] as const)("refuses a member who is %s and changes nothing", async (role) => {
    const { writes } = openCompany(role);

    for (const response of [await post("delete", USED), await post("delete", UNUSED), await post("archive", USED), await post("restore", ARCHIVED)]) {
      expect(response.status).toBe(403);
      expect((await response.json()).error.message).toBe("Seul un administrateur peut supprimer, archiver ou restaurer un chantier.");
    }
    expect(writes).toEqual([]);
  });

  it.each(["delete", "archive", "restore"])("does not report success when %s reaches no row", async (action) => {
    const { tables } = openCompany("admin");
    const before = structuredClone(tables.delivery_sites);

    for (const id of [ELSEWHERE, "22222222-2222-4222-8222-222222222229"]) {
      const response = await post(action, id);
      expect(response.status).toBe(404);
      expect((await response.json()).error.message).toBe("Chantier introuvable.");
    }
    expect(tables.delivery_sites).toEqual(before);
  });

  it("refuses an unknown action", async () => {
    const { writes } = openCompany("admin");

    expect((await post("purge", UNUSED)).status).toBe(400);
    expect(writes).toEqual([]);
  });
});
