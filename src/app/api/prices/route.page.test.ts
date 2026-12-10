import { createClient, type User } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/prices/route";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: vi.fn() }));

/**
 * Failure modes guarded here (GET /api/prices?view=page, « Prix fournisseurs »):
 *  1. the « État du tarif », « Sans référence fournisseur » or unit filters, or the validity sort, never reach
 *     public.supplier_prices_page;
 *  2. a tariff's state, last day and supplier reference are not returned, so the table cannot show them;
 *  3. the counters per state, the count without supplier reference or the supplier and unit choices are lost;
 *  4. an older caller's `freshness` filter is refused, or an unknown state or flag value is accepted.
 */

const BASE = "http://localhost:54321";
const USER = "11111111-1111-4111-8111-111111111111";
const ACTIVE = "22222222-2222-4222-8222-222222222222";
const SUPPLIER = "33333333-3333-4333-8333-333333333333";
const OFFER = "44444444-4444-4444-8444-444444444444";

function installClient() {
  const rpcBodies: Array<{ name: string; body: Record<string, unknown> }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/rest/v1/tenant_memberships") return Response.json([{ tenant_id: ACTIVE, role: "engineer" }]);
    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const name = url.pathname.slice("/rest/v1/rpc/".length);
      rpcBodies.push({ name, body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown> });
      if (name === "supplier_prices_summary") {
        return Response.json([{
          total_count: 12, fresh_count: 3, aging_count: 4, stale_count: 5, unique_suppliers_count: 2,
          current_count: 6, watch_count: 2, expired_count: 3, upcoming_count: 1, missing_supplier_reference_count: 4,
          suppliers: [{ id: SUPPLIER, name: "Fournisseur fictif" }], units: ["ml", "u"],
        }]);
      }
      return Response.json([{
        id: OFFER, supplier_id: SUPPLIER, product_id: "55555555-5555-4555-8555-555555555555",
        supplier_catalog_item_id: "66666666-6666-4666-8666-666666666666", supplier_sku: null, unit: "ml",
        unit_price_cents: 1250, currency: "EUR", valid_from: "2026-11-20", valid_to: "2026-12-31",
        supplier_name: "Fournisseur fictif", product_name: "Tube fictif", product_reference: "TUB-1",
        freshness: "fresh", age_days: 3, validity_state: "watch", validity_end: "2026-12-31",
        supplier_reference: null, total_count: 1,
      }]);
    }
    return Response.json([]);
  });
  const client = createClient<Database>(BASE, "fixture-key", { auth: { persistSession: false }, global: { fetch } });
  vi.spyOn(client.auth, "getUser").mockResolvedValue({ data: { user: { id: USER } as User }, error: null });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(client);
  return { rpcBodies };
}

describe("GET /api/prices?view=page", () => {
  it("hands the state, missing-reference and unit filters and the validity sort to the page (1)", async () => {
    const { rpcBodies } = installClient();

    const response = await GET(new Request(
      `${BASE}/api/prices?view=page&state=expired&state=watch&missing_supplier_reference=1&unit=ml&sort=validity&dir=asc`,
    ));

    expect(response.status).toBe(200);
    expect(rpcBodies.find(({ name }) => name === "supplier_prices_page")?.body).toMatchObject({
      p_states: ["expired", "watch"], p_missing_supplier_reference: true, p_units: ["ml"], p_sort: "validity", p_dir: "asc",
    });
  });

  it("returns each tariff's state, last day and supplier reference, the counters and the filter choices (2, 3)", async () => {
    installClient();

    const response = await GET(new Request(`${BASE}/api/prices?view=page`));
    const body = await response.json() as {
      data: { items: Array<Record<string, unknown>>; counters: Record<string, number>; facets: Record<string, unknown> };
    };

    expect(body.data.items[0]).toMatchObject({ _validityState: "watch", _validityEnd: "2026-12-31", _supplierReference: null });
    expect(body.data.counters).toMatchObject({
      total: 12, uniqueSuppliers: 2, current: 6, watch: 2, expired: 3, upcoming: 1, missingSupplierReference: 4,
    });
    expect(body.data.facets).toEqual({ suppliers: [{ id: SUPPLIER, name: "Fournisseur fictif" }], units: ["ml", "u"] });
  });

  it("keeps the legacy freshness filter and leaves the new filters off by default (4)", async () => {
    const { rpcBodies } = installClient();

    const response = await GET(new Request(`${BASE}/api/prices?view=page&freshness=stale`));

    expect(response.status).toBe(200);
    expect(rpcBodies.find(({ name }) => name === "supplier_prices_page")?.body).toMatchObject({
      p_freshness: ["stale"], p_states: [], p_missing_supplier_reference: false, p_units: [],
    });
  });

  it("refuses an unknown state or flag value before any read (4)", async () => {
    const { rpcBodies } = installClient();

    expect((await GET(new Request(`${BASE}/api/prices?view=page&state=fresh`))).status).toBe(400);
    expect((await GET(new Request(`${BASE}/api/prices?view=page&missing_supplier_reference=oui`))).status).toBe(400);
    expect(rpcBodies).toEqual([]);
  });
});
