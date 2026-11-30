import { createClient, type User } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { GET as getCatalogue } from "@/app/api/catalogue/route";
import { GET as getPrices } from "@/app/api/prices/route";
import { GET as getPriceLookups } from "@/app/api/prices/lookups/route";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { Database } from "@/types/database";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

const BASE = "http://localhost:54321";
const USER = "11111111-1111-4111-8111-111111111111";
const ACTIVE = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const SUPPLIER = "44444444-4444-4444-8444-444444444444";
const PRODUCT = "55555555-5555-4555-8555-555555555555";
const PRICE_ITEM = `/api/prices?view=supplier-item&supplier_id=${SUPPLIER}&product_id=${PRODUCT}`;

function installClient(activeTenant: string | null, readRows: (url: URL) => Response) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/rest/v1/tenant_memberships") {
      expect(url.searchParams.get("user_id")).toBe("eq." + USER);
      expect(url.searchParams.get("tenants.is_active")).toBe("eq.true");
      expect(url.searchParams.get("order")).toBe("is_default.desc,created_at.asc");
      expect(url.searchParams.get("limit")).toBe("1");
      return Response.json(activeTenant ? [{ tenant_id: activeTenant, role: "engineer" }] : []);
    }
    return readRows(url);
  });
  const client = createClient<Database>(BASE, "fixture-key", {
    auth: { persistSession: false },
    global: { fetch },
  });
  vi.spyOn(client.auth, "getUser").mockResolvedValue({ data: { user: { id: USER } as User }, error: null });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(client);
}

describe("active company on catalogue and price reads", () => {
  it.each([
    { path: "/api/catalogue", get: getCatalogue },
    { path: "/api/catalogue?view=page", get: getCatalogue },
    { path: "/api/prices", get: getPrices },
    { path: "/api/prices?view=page", get: getPrices },
    { path: PRICE_ITEM, get: getPrices },
    { path: "/api/prices/lookups", get: getPriceLookups },
  ])("returns 403 for $path without an active company", async ({ path, get }) => {
    const readRows = vi.fn((url: URL) => {
      expect(url.pathname).toMatch(/^\/rest\/v1\/(?:products|supplier_pricebook|supplier_catalog_items|rpc\/(?:catalogue_products_page|catalogue_products_summary|price_lookup_options))$/u);
      return Response.json([]);
    });
    installClient(null, readRows);

    const response = await get(new Request(new URL(path, BASE)));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
    expect(readRows).not.toHaveBeenCalled();
  });

  it.each([
    { path: "/api/catalogue", get: getCatalogue, table: "products" },
    { path: "/api/prices", get: getPrices, table: "supplier_pricebook" },
  ])("returns only the active company's rows from $path", async ({ path, get, table }) => {
    installClient(ACTIVE, (url) => {
      expect(url.pathname).toBe("/rest/v1/" + table);
      const filter = url.searchParams.get("tenant_id");
      const rows = [{ id: "active-row", tenant_id: ACTIVE }, { id: "other-row", tenant_id: OTHER }];
      return Response.json(rows.filter((row) => !filter || filter === "eq." + row.tenant_id));
    });

    const response = await get(new Request(new URL(path, BASE)));

    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.data.items.map((item: { id: string }) => item.id)).toEqual(["active-row"]);
  });

  it("reads a supplier item with the active company and both requested ids", async () => {
    installClient(ACTIVE, (url) => {
      expect(url.pathname).toBe("/rest/v1/supplier_catalog_items");
      expect(url.searchParams.get("supplier_id")).toBe("eq." + SUPPLIER);
      expect(url.searchParams.get("product_id")).toBe("eq." + PRODUCT);
      return Response.json(url.searchParams.get("tenant_id") === "eq." + ACTIVE
        ? [{ id: "active-item", tenant_id: ACTIVE, supplier_id: SUPPLIER, product_id: PRODUCT }]
        : []);
    });

    const response = await getPrices(new Request(new URL(PRICE_ITEM, BASE)));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { item: { id: "active-item" } } });
  });
});
