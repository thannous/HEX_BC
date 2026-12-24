import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { GET } from "@/app/api/orders/route";
import { orderDirectoryScope } from "@/lib/purchase-orders/directory-scope";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const SUPPLIER_ID = "44444444-4444-4444-8444-444444444444";
const SITE_ID = "55555555-5555-4555-8555-555555555555";

const ORDER_ROW = {
  id: ORDER_ID,
  reference: "C-2608-001",
  created_at: "2026-08-01T10:00:00.000Z",
  status: "draft",
  expected_delivery_date: "2026-08-20",
  total_ht_cents: 1500,
  total_tax_cents: 300,
  total_ttc_cents: 1800,
  edit_revision: 1,
  suppliers: { id: SUPPLIER_ID, name: "Arcus" },
  delivery_sites: { id: SITE_ID, name: "Chantier Nord" },
};

const ITEM_ROW = {
  id: "66666666-6666-4666-8666-666666666666",
  purchase_order_id: ORDER_ID,
  designation: "Tube",
  reference: "TUB-15",
  quantity: 2,
  unit_price_ht_cents: 750,
  line_total_ht_cents: 1500,
  line_tax_cents: 300,
  line_total_ttc_cents: 1800,
  tax_rate_bp: 2000,
  unit: "u",
  price_unit: "u",
  product_id: null,
  is_source_linked: false,
  source_estimate_item_id: null,
  source_selected_supplier_price_id: null,
};

function createOrdersSupabase(options: {
  authenticated?: boolean;
  orders?: unknown[];
  devis?: Array<{ purchase_order_id: string }>;
  items?: typeof ITEM_ROW[];
} = {}) {
  const tables: string[] = [];
  const rpc = vi.fn(async (name: string, args: { p_order_ids: string[] }) => {
    if (name !== "get_purchase_order_documents") throw new Error(`Unexpected RPC: ${name}`);
    return {
      data: {
        orders: args.p_order_ids.map((id) => ({
          ...ORDER_ROW,
          id,
          items: (options.items ?? [ITEM_ROW]).filter((item) => item.purchase_order_id === id),
        })),
      },
      error: null,
    };
  });

  const supabase = {
    rpc,
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: {
          user: options.authenticated === false ? null : { id: USER_ID },
        },
        error: null,
      }),
    },
    from: vi.fn((table: string) => {
      tables.push(table);

      if (table === "purchase_orders") {
        return {
          select: vi.fn(() => ({
            order: vi.fn(async () => ({
              data: options.orders ?? [ORDER_ROW],
              error: null,
            })),
          })),
        };
      }

      if (table === "purchase_order_devis") {
        return {
          select: vi.fn(() => ({
            in: vi.fn(async () => ({
              data: options.devis ?? [{ purchase_order_id: ORDER_ID }],
              error: null,
            })),
          })),
        };
      }

      if (table === "suppliers") {
        return {
          select: vi.fn(() => ({
            order: vi.fn(async () => ({
              data: [{ id: SUPPLIER_ID, name: "Arcus" }],
              error: null,
            })),
          })),
        };
      }

      if (table === "delivery_sites") {
        return {
          select: vi.fn(() => ({
            order: vi.fn(async () => ({
              data: [{ id: SITE_ID, name: "Chantier Nord" }],
              error: null,
            })),
          })),
        };
      }

      throw new Error(`Unexpected table: ${table}`);
    }),
  };

  return { supabase, tables, rpc };
}

describe("GET /api/orders", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses view=items without at least one order_id (no tenant-wide dump)", async () => {
    const { supabase } = createOrdersSupabase();
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    const response = await GET(
      new Request("http://localhost/api/orders?view=items")
    );

    expect(response.status).toBe(400);
  });
});

/**
 * #620: row policies show a member of several companies the orders, suppliers and sites of all of them. The order
 * list, its lookups, its export and the compatible inventory show the active company only, as GET /api/suppliers.
 * This fake applies every `.eq()` filter it is given, so a read without the company filter returns the other one's rows,
 * and answers a plain column list (`select("id, name")`) with those columns only, as PostgREST does.
 */
describe("GET /api/orders for a member of two companies", () => {
  const ACTIVE = "33333333-3333-4333-8333-333333333333";
  const OTHER = "33333333-3333-4333-8333-333333333334";
  const OTHER_ORDER = "22222222-2222-4222-8222-222222222223";
  const OTHER_SUPPLIER = "44444444-4444-4444-8444-444444444445";
  const OTHER_SITE = "55555555-5555-4555-8555-555555555556";

  type Row = Record<string, unknown>;

  function membership(tenantId: string, isDefault: boolean) {
    return {
      id: `membership-${tenantId}`, tenant_id: tenantId, user_id: USER_ID, role: "admin", is_default: isDefault,
      created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
      tenants: { is_active: true, name: "Entreprise fictive" },
    };
  }

  function twoCompanies(memberships: Row[]) {
    const ranges: Record<string, [number, number][]> = {};
    const tables: Record<string, Row[]> = {
      tenant_memberships: memberships,
      purchase_orders: [
        { ...ORDER_ROW, tenant_id: OTHER, id: OTHER_ORDER, reference: "C-2608-900", quote_counts: [{ count: 0 }],
          suppliers: { id: OTHER_SUPPLIER, name: "Borée" }, delivery_sites: { id: OTHER_SITE, name: "Chantier Sud" } },
        { ...ORDER_ROW, tenant_id: ACTIVE, quote_counts: [{ count: 1 }] },
      ],
      suppliers: [
        { id: OTHER_SUPPLIER, tenant_id: OTHER, name: "Borée" },
        { id: SUPPLIER_ID, tenant_id: ACTIVE, name: "Arcus" },
      ],
      delivery_sites: [
        { id: OTHER_SITE, tenant_id: OTHER, name: "Chantier Sud" },
        { id: SITE_ID, tenant_id: ACTIVE, name: "Chantier Nord" },
      ],
    };
    const rpc = vi.fn(async (_name: string, args: { p_order_ids: string[] }) => ({
      data: { orders: args.p_order_ids.map((id) => ({
        ...ORDER_ROW, id, project_id: null, project: null, delivery_mode: "site", items: [],
      })) },
      error: null,
    }));

    function from(table: string) {
      if (!tables[table]) throw new Error(`Unexpected table: ${table}`);
      const filters: Array<[string, unknown]> = [];
      let head = false;
      let window: [number, number] | null = null;
      // Embedded resources, aliases and `*` keep the whole fictive row; the tests read only the fields they assert.
      let projection: string[] | null = null;
      const builder = {
        select(columns?: string, options?: { head?: boolean }) {
          head = options?.head === true;
          projection = columns && /^[\w\s,]+$/.test(columns) ? columns.split(",").map((column) => column.trim()) : null;
          return builder;
        },
        eq(column: string, value: unknown) { filters.push([column, value]); return builder; },
        order() { return builder; },
        limit() { return builder; },
        range(start: number, end: number) {
          window = [start, end];
          (ranges[table] ??= []).push(window);
          return builder;
        },
        then<T>(resolve: (value: { data: Row[] | null; error: null; count: number }) => T) {
          // The membership read also filters on its joined tenant (`tenants.is_active`): every fictive company is active.
          const matching = tables[table].filter((row) => filters.every(([key, value]) =>
            key.includes(".") || row[key] === value));
          const windowed = window ? matching.slice(window[0], window[1] + 1) : matching;
          const rows = projection
            ? windowed.map((row) => Object.fromEntries(projection!.map((column) => [column, row[column]])))
            : windowed;
          return Promise.resolve({ data: head ? null : rows, error: null, count: matching.length }).then(resolve);
        },
      };
      return builder;
    }

    const supabase = {
      rpc,
      auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: USER_ID } }, error: null }) },
      from: vi.fn(from),
    };
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    return { rpc, tables, ranges, from: supabase.from };
  }

  const activeFirst = [membership(ACTIVE, true), membership(OTHER, false)];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("pages and counts the active company's orders only (view=page)", async () => {
    twoCompanies(activeFirst);

    const response = await GET(new Request("http://localhost/api/orders?view=page"));
    const { data } = await response.json();

    expect(response.status).toBe(200);
    expect(data.items.map((order: { id: string }) => order.id)).toEqual([ORDER_ID]);
    expect(data.pagination.totalItems).toBe(1);
  });

  it("offers the active company's suppliers and sites and counts its orders (view=lookups)", async () => {
    twoCompanies(activeFirst);

    const response = await GET(new Request("http://localhost/api/orders?view=lookups"));
    const { data } = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({
      suppliers: [{ id: SUPPLIER_ID, name: "Arcus" }],
      delivery_sites: [{ id: SITE_ID, name: "Chantier Nord" }],
      totalOrders: 1,
    });
  });

  it("reads 1,001 suppliers and sites of this company in two pages each, with the last rows sorted", async () => {
    const { tables, ranges } = twoCompanies(activeFirst);
    for (const table of ["suppliers", "delivery_sites"]) {
      for (let i = 1; i <= 1000; i++) {
        tables[table].push({ id: `${table}-${i}`, tenant_id: ACTIVE, name: i === 1000 ? "Aard" : "Delta" });
      }
    }

    const response = await GET(new Request("http://localhost/api/orders?view=lookups"));
    expect(response.status).toBe(200);
    const { data } = await response.json();
    for (const table of ["suppliers", "delivery_sites"]) {
      expect(data[table]).toHaveLength(1001);
      expect(data[table][0]).toEqual({ id: `${table}-1000`, name: "Aard" });
      expect(data[table].map((row: { id: string }) => row.id).sort()).toEqual(
        tables[table].filter((row) => row.tenant_id === ACTIVE).map((row) => row.id).sort(),
      );
      expect(ranges[table]).toEqual([[0, 999], [1000, 1999]]);
    }
    expect(data.totalOrders).toBe(1);
  });

  it.each(["page", "lookups", "export"])("compares the optional directory scope before reading %s", async (view) => {
    const { from } = twoCompanies(activeFirst);
    const request = (scope: string) => GET(new Request("http://localhost/api/orders?view=" + view, {
      headers: { "x-order-directory-scope": scope },
    }));
    for (const scope of [
      orderDirectoryScope({ userId: USER_ID, tenantId: OTHER }),
      orderDirectoryScope({ userId: "other-member", tenantId: ACTIVE }),
      "invalid",
    ]) {
      const response = await request(scope);
      expect(response.status).toBe(409);
      expect((await response.json()).error.message).toMatch(/Rechargez la page/);
    }
    expect(from).toHaveBeenCalled();
    expect(from.mock.calls.every(([table]) => table === "tenant_memberships")).toBe(true);
    const success = await request(orderDirectoryScope({ userId: USER_ID, tenantId: ACTIVE }));
    expect(success.status).toBe(200);
    expect(from).toHaveBeenCalledWith("purchase_orders");
  });

  it("exports the active company's selection only (view=export)", async () => {
    const { rpc } = twoCompanies(activeFirst);

    const response = await GET(new Request("http://localhost/api/orders?view=export"));

    expect(response.status).toBe(200);
    expect((await response.json()).data.selection_count).toBe(1);
    expect(rpc).toHaveBeenCalledWith("get_purchase_order_documents", { p_order_ids: [ORDER_ID] });
  });

  it("keeps the compatible inventory to the active company (no view)", async () => {
    twoCompanies(activeFirst);

    const response = await GET(new Request("http://localhost/api/orders"));
    const { data } = await response.json();

    expect(response.status).toBe(200);
    expect(data.items.map((order: { id: string }) => order.id)).toEqual([ORDER_ID]);
    expect(data.suppliers.map((supplier: { id: string }) => supplier.id)).toEqual([SUPPLIER_ID]);
    expect(data.delivery_sites.map((site: { id: string }) => site.id)).toEqual([SITE_ID]);
    expect(data.totalOrders).toBe(1);
  });

  it("follows the active company when it is the other one", async () => {
    // The fake keeps the rows in the order given: the default membership comes first, as the real read sorts them.
    twoCompanies([membership(OTHER, true), membership(ACTIVE, false)]);

    const response = await GET(new Request("http://localhost/api/orders?view=page"));

    expect((await response.json()).data.items.map((order: { id: string }) => order.id)).toEqual([OTHER_ORDER]);
  });

  it.each([
    ["view=page", "?view=page"],
    ["view=lookups", "?view=lookups"],
    ["view=export", "?view=export"],
    ["the default view", ""],
  ])("answers 403 to a user without an active company (%s)", async (_label, search) => {
    const { rpc } = twoCompanies([]);

    const response = await GET(new Request(`http://localhost/api/orders${search}`));

    expect(response.status).toBe(403);
    expect((await response.json()).error).toMatchObject({ message: "Aucune entreprise active pour votre compte. Contactez votre administrateur." });
    expect(rpc).not.toHaveBeenCalled();
  });
});
