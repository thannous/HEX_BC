import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { POST } from "@/app/api/catalogue/workbook-import/supplier-prices/route";
import type { CostingWorkbookPurchasesReport } from "@/lib/catalogue/costing-workbook-purchases-contract";
import { createFakeSupabase, fakeMembership, type FakeRow, type FakeRpcHandler } from "@/lib/material-requests/server.test-utils";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Failure modes of the dated supplier prices import (« Achats » and « Fournisseurs » of the costing workbook).
 * The write is apply_product_price_template, proved by its own pgTAP; here it counts its rows. Companies, suppliers,
 * articles and documents are invented.
 *  1. A price is attached to another company's article or supplier, or a homonym there makes a match ambiguous.
 *  2. A supplier written another way (« TF » for « Tubes Fictifs ») is not found through the name the office
 *     associated with it; an unknown supplier, or a label that names none, is dropped silently instead of listed.
 *  3. A row without « ID (nous) » is dropped although the catalogue holds its supplier reference for one article.
 *  4. A price the catalogue already holds for that date is written twice, or a former price overwrites the current.
 *  5. A price finer than a cent is rounded without saying so; the document a price comes from is lost.
 *  6. The preview writes, or the confirmation writes without the preview's token or against a changed catalogue.
 *  7. Another supplier code on a later row of the same article makes the whole import fail in the database.
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const OTHER_TENANT = "10000000-0000-4000-8000-000000000002";
const ADMIN = "20000000-0000-4000-8000-000000000001";
const TUBES = "40000000-0000-4000-8000-000000000001";
const VALVES = "40000000-0000-4000-8000-000000000002";
const FOREIGN_SUPPLIER = "40000000-0000-4000-8000-000000000009";
const TUBE = "90000000-0000-4000-8000-000000000001";
const VALVE = "90000000-0000-4000-8000-000000000002";
const FOREIGN_PRODUCT = "90000000-0000-4000-8000-000000000009";
const VALVE_ITEM = "50000000-0000-4000-8000-000000000001";

// Excel serials: 46277 is 2026-09-12, 46110 is 2026-03-29.
const SEPT_12 = 46277;
const MARCH_29 = 46110;

const HEADER = ["ID (nous)", "Fournisseur", "Désignation", "Réf.", "Prix unitaire", "Unité de prix", "Date du prix", "Document",
  "Ancien prix 1", "Date ancien prix 1", "Document ancien prix 1", "Report en base"];
type Cell = string | number | null;
const row = (values: Record<string, Cell>): Cell[] => HEADER.map((header) => values[header] ?? null);

const PURCHASES: Cell[][] = [
  HEADER,
  // Row 2: current and former price of a known article, supplier written as the office associated it.
  row({ "ID (nous)": "TUB.F.20", "Fournisseur": "TF", "Réf.": "TF-20", "Prix unitaire": 4.31, "Unité de prix": "m",
    "Date du prix": SEPT_12, "Document": "Devis D-2", "Ancien prix 1": 3.6, "Date ancien prix 1": MARCH_29, "Document ancien prix 1": "Devis D-1" }),
  // Row 3: no ID; the catalogue holds the valve's code at Robinets Fictifs. Its price is finer than a cent.
  row({ "Fournisseur": "Robinets Fictifs", "Réf.": "RF-15", "Prix unitaire": 12.345, "Unité de prix": "pièce", "Date du prix": SEPT_12, "Document": "Facture F-9" }),
  // Row 4: no ID and a code nobody knows.
  row({ "Fournisseur": "Robinets Fictifs", "Réf.": "RF-99", "Prix unitaire": 7, "Date du prix": SEPT_12 }),
  // Row 5: a supplier the catalogue does not have; only another company has it.
  row({ "ID (nous)": "TUB.F.20", "Fournisseur": "Négoce Ailleurs", "Prix unitaire": 5, "Date du prix": SEPT_12 }),
  // Row 6: a slot number in the supplier column.
  row({ "ID (nous)": "TUB.F.20", "Fournisseur": "1", "Prix unitaire": 5, "Date du prix": SEPT_12 }),
  // Row 7: an article only another company holds.
  row({ "ID (nous)": "COU.F.20", "Fournisseur": "Tubes Fictifs", "Prix unitaire": 2, "Date du prix": SEPT_12 }),
  // Row 8: the valve's price the catalogue already holds for that date.
  row({ "ID (nous)": "VAN.F.15", "Fournisseur": "Robinets Fictifs", "Réf.": "RF-15", "Prix unitaire": 11, "Date du prix": MARCH_29 }),
  // Row 9: the same tube, supplier and date as row 2, under another supplier code.
  row({ "ID (nous)": "TUB.F.20", "Fournisseur": "Tubes Fictifs", "Réf.": "TF-20B", "Prix unitaire": 4.4, "Date du prix": SEPT_12 }),
  // Row 10: same tube at another date, under another supplier code: kept, its code noted.
  row({ "ID (nous)": "TUB.F.20", "Fournisseur": "Tubes Fictifs", "Réf.": "TF-20B", "Prix unitaire": 4.5, "Date du prix": 46300 }),
];

const applyTemplate: FakeRpcHandler = (args) => ({
  data: { created_products: 0, updated_products: 0, created_prices: (args.price_rows as unknown[]).length, skipped_prices: 0 },
});

function product(id: string, reference: string, extra: FakeRow = {}): FakeRow {
  return { id, tenant_id: TENANT, reference, workbook_source_reference: null, designation: `Fiche ${reference}`, unit: "ml", is_active: true, ...extra };
}
function supplier(id: string, name: string, extra: FakeRow = {}): FakeRow {
  return { id, tenant_id: TENANT, name, city: null, email: null, siret: null, created_at: "2026-10-01T09:00:00.000Z", is_active: true, ...extra };
}

function seed() {
  const fake = createFakeSupabase({
    userId: ADMIN,
    rpc: { apply_product_price_template: applyTemplate },
    tables: {
      tenant_memberships: [fakeMembership(ADMIN, TENANT, "admin")],
      products: [
        product(TUBE, "TUB.F.20"),
        product(VALVE, "VAN.F.15", { unit: "u" }),
        product(FOREIGN_PRODUCT, "COU.F.20", { tenant_id: OTHER_TENANT }),
        // Another company's homonym of the tube must not make it ambiguous (1).
        product("90000000-0000-4000-8000-000000000008", "TUB.F.20", { tenant_id: OTHER_TENANT }),
      ],
      suppliers: [
        supplier(TUBES, "Tubes Fictifs"),
        supplier(VALVES, "Robinets Fictifs"),
        supplier(FOREIGN_SUPPLIER, "Négoce Ailleurs", { tenant_id: OTHER_TENANT }),
      ],
      supplier_aliases: [
        { id: "a1", tenant_id: TENANT, supplier_id: TUBES, alias_key: "tf", created_by: ADMIN },
        // Another company's association of the same name points elsewhere (1).
        { id: "a2", tenant_id: OTHER_TENANT, supplier_id: FOREIGN_SUPPLIER, alias_key: "negoce ailleurs", created_by: ADMIN },
      ],
      supplier_catalog_items: [
        { id: VALVE_ITEM, tenant_id: TENANT, product_id: VALVE, supplier_id: VALVES, supplier_sku: "RF-15", product_url: null,
          is_active: true, reference_needs_review: false },
        // Another company's item with the same code is no match (1).
        { id: "50000000-0000-4000-8000-000000000009", tenant_id: OTHER_TENANT, product_id: FOREIGN_PRODUCT, supplier_id: VALVES,
          supplier_sku: "RF-99", product_url: null, is_active: true, reference_needs_review: false },
      ],
      supplier_pricebook: [
        { id: "60000000-0000-4000-8000-000000000001", tenant_id: TENANT, supplier_catalog_item_id: VALVE_ITEM, currency: "EUR",
          valid_from: "2026-03-29", min_quantity: 1, unit_price_cents: 1100, unit: "u" },
      ],
    },
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
  return fake;
}

async function send(body: unknown) {
  const response = await POST(new Request("http://localhost/api/catalogue/workbook-import/supplier-prices", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
  const payload = (await response.json()) as { data?: CostingWorkbookPurchasesReport; error?: { code: string; message: string } };
  return { status: response.status, data: payload.data, error: payload.error };
}

describe("POST /api/catalogue/workbook-import/supplier-prices", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("proposes each dated price with its article, supplier and document, and writes nothing (2, 3, 4, 5, 6)", async () => {
    const fake = seed();

    const preview = await send({ purchases: PURCHASES, confirm: false, source_name: "bible-fictive.xlsm" });

    expect(preview.status).toBe(200);
    expect(fake.rpcArgs).toEqual([]);
    expect(preview.data).toMatchObject({ confirmed: false, to_import: 4, imported: 0, already_registered: 1, duplicates: 1 });
    expect(preview.data?.preview_token).toMatch(/^[a-f0-9]{64}$/);
    expect(preview.data?.proposed.map(({ row, slot, product_id, matched_by, supplier_id, supplier_sku, unit_price_cents, rounded_from, unit, article_unit, valid_from, document }) =>
      ({ row, slot, product_id, matched_by, supplier_id, supplier_sku, unit_price_cents, rounded_from, unit, article_unit, valid_from, document }))).toEqual([
      { row: 2, slot: "current", product_id: TUBE, matched_by: "workbook_code", supplier_id: TUBES, supplier_sku: "TF-20",
        unit_price_cents: 431, rounded_from: null, unit: "ml", article_unit: null, valid_from: "2026-09-12", document: "Devis D-2" },
      { row: 2, slot: "former_1", product_id: TUBE, matched_by: "workbook_code", supplier_id: TUBES, supplier_sku: "TF-20",
        unit_price_cents: 360, rounded_from: null, unit: "ml", article_unit: null, valid_from: "2026-03-29", document: "Devis D-1" },
      { row: 3, slot: "current", product_id: VALVE, matched_by: "supplier_reference", supplier_id: VALVES, supplier_sku: "RF-15",
        unit_price_cents: 1235, rounded_from: 12.345, unit: "u", article_unit: null, valid_from: "2026-09-12", document: "Facture F-9" },
      // Row 10: another code at the same supplier keeps its price; the article keeps its first code (7).
      { row: 10, slot: "current", product_id: TUBE, matched_by: "workbook_code", supplier_id: TUBES, supplier_sku: null,
        unit_price_cents: 450, rounded_from: null, unit: "ml", article_unit: null, valid_from: "2026-10-05", document: null },
    ]);
    expect(preview.data?.not_imported.map(({ row, reason }) => [row, reason])).toEqual([
      [4, "supplier_reference_unknown"],
      [5, "supplier_not_found"],
      [6, "not_a_supplier"],
      [7, "article_not_found"],
    ]);
    expect(preview.data?.suppliers_to_resolve).toEqual([{ label: "Négoce Ailleurs", prices: 1, reason: "supplier_not_found", candidates: [] }]);
    expect(preview.data?.not_suppliers).toEqual([{ label: "1", prices: 1 }]);
  });

  it("writes exactly the previewed prices in the active company, with their source in the note (1, 5, 6, 7)", async () => {
    const fake = seed();
    const preview = await send({ purchases: PURCHASES, confirm: false, source_name: "bible-fictive.xlsm" });

    const confirmed = await send({ purchases: PURCHASES, confirm: true, preview_token: preview.data?.preview_token, source_name: "bible-fictive.xlsm" });

    expect(confirmed.status).toBe(200);
    expect(confirmed.data).toMatchObject({ confirmed: true, imported: 4, preview_token: null });
    expect(fake.rpcArgs).toHaveLength(1);
    const { args } = fake.rpcArgs[0];
    expect(args).toMatchObject({ product_rows: [], target_tenant_id: TENANT, expected_created_prices: 4, expected_retained_prices: [] });
    const rows = args.price_rows as Array<Record<string, unknown>>;
    expect(rows[0]).toEqual({
      product_id: TUBE, product_reference: "TUB.F.20", supplier_id: TUBES, supplier_name: "Tubes Fictifs", supplier_sku: "TF-20",
      product_url: null, unit: "ml", min_quantity: 1, unit_price_cents: 431, currency: "EUR", valid_from: "2026-09-12",
      valid_to: "2027-03-12", is_active: true,
      notes: "Classeur « bible-fictive.xlsm » · Achats ligne 2, prix actuel · Devis D-2",
    });
    expect(rows[2].notes).toBe("Classeur « bible-fictive.xlsm » · Achats ligne 3, prix actuel · Facture F-9 · prix du classeur 12,345 €, arrondi au centime");
    expect(rows[3]).toMatchObject({ supplier_sku: null, notes: expect.stringContaining("réf. fournisseur sur cette ligne : TF-20B") });
  });

  it("refuses a confirmation without the preview's token, or against a catalogue changed since (6)", async () => {
    const fake = seed();

    const withoutToken = await send({ purchases: PURCHASES, confirm: true });
    expect(withoutToken.status).toBe(400);

    const stale = await send({ purchases: PURCHASES, confirm: true, preview_token: "0".repeat(64) });
    expect(stale.status).toBe(409);
    expect(fake.rpcArgs).toEqual([]);
  });

  it("reads the recorded prices of the suppliers sheet with the page of the article", async () => {
    seed();
    const header = ["Fournisseur", "ID (nous)", "Référence fournisseur", "Unité", "Prix relevé (€/unité)", "Date relevé", "URL"];

    const preview = await send({
      supplier_prices: [header, ["Robinets Fictifs", "VAN.F.15", "RF-15", "U", 13, SEPT_12, "https://robinets.example/rf-15"]],
      confirm: false,
    });

    expect(preview.data?.proposed).toEqual([expect.objectContaining({
      sheet: "Fournisseurs", row: 2, slot: "recorded", product_id: VALVE, unit_price_cents: 1300, unit: "u", valid_from: "2026-09-12",
    })]);
  });
});
