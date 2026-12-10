import { createClient, type User } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/catalogue/route";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

/**
 * The catalogue page filtered on one import (« voir ces articles », « compléter les M sans prix » of the banner):
 * the import is handed to public.catalogue_products_page, which keeps the active company's articles of that import;
 * an identifier that is not a UUID is refused before any read. The « Sans prix de référence » filter is handed the
 * same way, and its counter comes from the same summary as the other counters.
 */

const BASE = "http://localhost:54321";
const USER = "11111111-1111-4111-8111-111111111111";
const ACTIVE = "22222222-2222-4222-8222-222222222222";
const BATCH = "b0000000-0000-4000-8000-000000000009";

function installClient() {
  const rpcBodies: Array<{ name: string; body: Record<string, unknown> }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/rest/v1/tenant_memberships") return Response.json([{ tenant_id: ACTIVE, role: "engineer" }]);
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = url.pathname.slice("/rest/v1/rpc/".length);
      rpcBodies.push({ name, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      return Response.json(name === "catalogue_products_summary"
        ? [{ active_count: 2484, draft_count: 0, archived_count: 0, with_reference_price_count: 408, without_reference_price_count: 2076 }]
        : [{ id: "a0000000-0000-4000-8000-000000000001", designation: "Flexible inox", unit_price_cents: 544, supplier_count: 3, total_count: 1 }]);
    }
    return Response.json([]);
  });
  const client = createClient<Database>(BASE, "fixture-key", { auth: { persistSession: false }, global: { fetch } });
  vi.spyOn(client.auth, "getUser").mockResolvedValue({ data: { user: { id: USER } as User }, error: null });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(client);
  return { rpcBodies, fetch };
}

describe("GET /api/catalogue?view=page&import_batch=…", () => {
  it("hands the import and the price state to the catalogue page", async () => {
    const { rpcBodies } = installClient();

    const response = await GET(new Request(`${BASE}/api/catalogue?view=page&import_batch=${BATCH}&price_status=none`));

    expect(response.status).toBe(200);
    expect(rpcBodies.find(({ name }) => name === "catalogue_products_page")?.body).toMatchObject({
      p_import_batch_id: BATCH, p_price_statuses: ["none"],
    });
  });

  it("keeps the whole catalogue without an import", async () => {
    const { rpcBodies } = installClient();

    await GET(new Request(`${BASE}/api/catalogue?view=page`));

    expect(rpcBodies.find(({ name }) => name === "catalogue_products_page")?.body).not.toHaveProperty("p_import_batch_id");
  });

  it("hands « Sans prix de référence » to the catalogue page and counts it from the summary", async () => {
    const { rpcBodies } = installClient();

    const response = await GET(new Request(`${BASE}/api/catalogue?view=page&reference_price=missing`));
    const body = await response.json() as { data: { counters: Record<string, number> } };

    expect(response.status).toBe(200);
    expect(rpcBodies.find(({ name }) => name === "catalogue_products_page")?.body).toMatchObject({
      p_reference_price_states: ["missing"],
    });
    expect(body.data.counters).toMatchObject({ withReferencePrice: 408, withoutReferencePrice: 2076 });
  });

  it("gives each article the number of suppliers it is linked to, read with the page", async () => {
    installClient();

    const response = await GET(new Request(`${BASE}/api/catalogue?view=page`));
    const body = await response.json() as { data: { items: Array<Record<string, unknown>> } };

    expect(body.data.items[0]).toMatchObject({ designation: "Flexible inox", _supplierCount: 3 });
  });

  it("gives each article its laying values, read beside the page in the active company (kits, lot 0)", async () => {
    const { fetch } = installClient();
    const ARTICLE = "a0000000-0000-4000-8000-000000000001";
    const ROLE = "c0000000-0000-4000-8000-000000000001";
    fetch.mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname === "/rest/v1/tenant_memberships") return Response.json([{ tenant_id: ACTIVE, role: "engineer" }]);
      if (url.pathname === "/rest/v1/rpc/catalogue_products_summary") return Response.json([{ active_count: 1 }]);
      if (url.pathname === "/rest/v1/rpc/catalogue_products_page") {
        return Response.json([{ id: ARTICLE, designation: "Flexible inox", unit_price_cents: 544, total_count: 1 }]);
      }
      if (url.pathname === "/rest/v1/products") {
        return Response.json([{
          id: ARTICLE, created_from_material_request: false, labor_hours_per_unit: 0.0125, labor_role_id: ROLE,
          default_k_fo: 1.1, default_k_mo: null,
        }]);
      }
      void init;
      return Response.json([]);
    });

    const response = await GET(new Request(`${BASE}/api/catalogue?view=page`));
    const body = await response.json() as { data: { items: Array<Record<string, unknown>> } };

    expect(body.data.items[0]).toMatchObject({
      id: ARTICLE, labor_hours_per_unit: 0.0125, labor_role_id: ROLE, default_k_fo: 1.1, default_k_mo: null,
    });
    const read = fetch.mock.calls.map(([input]) => new URL(input instanceof Request ? input.url : input))
      .find((url) => url.pathname === "/rest/v1/products");
    expect(read?.searchParams.get("select")).toContain("labor_hours_per_unit");
    expect(read?.searchParams.get("tenant_id")).toBe(`eq.${ACTIVE}`);
  });

  it("refuses a reference price state it does not know before reading anything", async () => {
    const { fetch } = installClient();

    const response = await GET(new Request(`${BASE}/api/catalogue?view=page&reference_price=none`));

    expect(response.status).toBe(400);
    expect(fetch.mock.calls.some(([input]) => String(input).includes("/rpc/"))).toBe(false);
  });

  it("refuses an import that is not an identifier before reading anything", async () => {
    const { fetch } = installClient();

    const response = await GET(new Request(`${BASE}/api/catalogue?view=page&import_batch=lot-12`));

    expect(response.status).toBe(400);
    expect(fetch.mock.calls.some(([input]) => String(input).includes("/rpc/"))).toBe(false);
  });
});
