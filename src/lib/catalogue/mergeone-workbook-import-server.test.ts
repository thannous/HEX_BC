import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { ARTICLE_COLUMNS, LEGACY_ARTICLE_COLUMNS, TARIFF_COLUMNS, headersOf, type ArticleColumnKey } from "@/lib/catalogue/mergeone-workbook-format";
import type { MergeOneWorkbookImportInput } from "@/lib/catalogue/mergeone-workbook-contract";
import { importMergeOneWorkbook, previewMergeOneWorkbook } from "@/lib/catalogue/mergeone-workbook-import-server";
import { createFakeSupabase, fakeMembership, type FakeRow } from "@/lib/material-requests/server.test-utils";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * The re-import endpoints around the planner (proved by mergeone-workbook-plan.test.ts) and the database functions
 * (proved by mergeone-workbook-import-batches.test.sql): who may call them, what they read (the active company only),
 * and that nothing is written unless the previewed file is applied whole.
 */

const TENANT = "10000000-0000-4000-8000-000000000001";
const OTHER_TENANT = "10000000-0000-4000-8000-000000000002";
const ADMIN = "20000000-0000-4000-8000-000000000001";
const VIEWER = "20000000-0000-4000-8000-000000000003";
const TUBE = "30000000-0000-4000-8000-000000000001";
const FOREIGN = "30000000-0000-4000-8000-000000000009";
const BATCH = "b0000000-0000-4000-8000-000000000001";
const ROLE = "50000000-0000-4000-8000-000000000001";

const productRow = (id: string, tenantId: string, reference: string, extra: FakeRow = {}): FakeRow => ({
  id, tenant_id: tenantId, reference, reference_normalized: reference.toLowerCase(), designation: `Article ${reference}`,
  supply_type_id: null, product_type: null, material: null, grade: null, dimensions: null, standard: null, unit: "u",
  unit_price_cents: 1200, reference_price_validation_id: "40000000-0000-4000-8000-000000000001", is_active: true,
  updated_at: "2026-12-01T10:00:00.000Z", created_by: ADMIN, ...extra,
});

function seed(role: "admin" | "viewer", withRoles = true) {
  const actor = role === "admin" ? ADMIN : VIEWER;
  const fake = createFakeSupabase({
    userId: actor,
    rpc: {
      import_mergeone_workbook_batch: () => ({
        data: { created_products: 1, updated_products: 1, created_prices: 0, updated_prices: 0, created_kits: 0, updated_kits: 0, batch_id: BATCH },
      }),
    },
    tables: {
      tenant_memberships: [fakeMembership(actor, TENANT, role)],
      supply_types: [], suppliers: [], product_packagings: [], supplier_pricebook: [], supplier_catalog_items: [],
      tenant_catalogue_policies: [], estimate_assemblies: [], estimate_assembly_items: [], estimate_assembly_members: [],
      labor_roles: withRoles ? [{ id: ROLE, tenant_id: TENANT, name: "Monteur", is_active: true, user_id: ADMIN },
        { id: FOREIGN, tenant_id: OTHER_TENANT, name: "Poseur B", is_active: true, user_id: ADMIN }] : [],
      products: [productRow(TUBE, TENANT, "DEMO-TUBE", { labor_hours_per_unit: 0.25 }), productRow(FOREIGN, OTHER_TENANT, "DEMO-B")],
    },
  });
  vi.mocked(createSupabaseServerClient).mockResolvedValue(fake.supabase as never);
  return fake;
}

const articleCells = (values: Partial<Record<ArticleColumnKey, string | number | null>>) =>
  ARTICLE_COLUMNS.map((column) => values[column.key] ?? null);

function input(rows: Array<Partial<Record<ArticleColumnKey, string | number | null>>>, extra: Partial<MergeOneWorkbookImportInput> = {}): MergeOneWorkbookImportInput {
  return {
    version: "4.0",
    source_name: "export-mergeone.xlsx",
    sheets: { articles: { headers: headersOf("articles"), rows: rows.map((values, index) => ({ row: index + 2, cells: articleCells(values) })) } },
    ...extra,
  };
}

const RENAMED = { id: TUBE, reference: "DEMO-TUBE", designation: "Tube renommé", unit: "u", reference_price: "12,00", archived: "non", labor_hours_per_unit: 0.25 };
const CREATED = { reference: "DEMO-NEW", designation: "Nouveau", unit: "ml", reference_price: "4,50",
  labor_hours_per_unit: 0, labor_role: "Monteur", default_k_fo: "1,123456", default_k_mo: "1,001" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("previewMergeOneWorkbook", () => {
  it("refuses a viewer before reading the catalogue", async () => {
    const fake = seed("viewer");
    await expect(previewMergeOneWorkbook(input([RENAMED]))).rejects.toMatchObject({ status: 403, code: "CATALOGUE_IMPORT_EDITORS_ONLY" });
    expect(fake.reads.filter((table) => table !== "tenant_memberships")).toEqual([]);
  });

  it("refuses headers that are not exactly the template's, and another workbook version", async () => {
    seed("admin");
    const shuffled = input([RENAMED]);
    shuffled.sheets.articles!.headers = [...headersOf("articles")].reverse();
    await expect(previewMergeOneWorkbook(shuffled)).rejects.toMatchObject({ status: 400, code: "MERGEONE_WORKBOOK_INVALID_HEADERS" });
    await expect(previewMergeOneWorkbook(input([RENAMED], { version: "3.0" })))
      .rejects.toMatchObject({ status: 400, code: "MERGEONE_WORKBOOK_VERSION_UNSUPPORTED" });
    const tariffsAsArticles = input([RENAMED]);
    tariffsAsArticles.sheets = { tariffs: { headers: TARIFF_COLUMNS.map((column) => column.header).slice(1), rows: [] }, articles: tariffsAsArticles.sheets.articles };
    await expect(previewMergeOneWorkbook(tariffsAsArticles)).rejects.toMatchObject({ code: "MERGEONE_WORKBOOK_INVALID_HEADERS" });
  });

  it("reads the active company only: another company's article ID is an error of its line", async () => {
    seed("admin");
    const preview = await previewMergeOneWorkbook(input([RENAMED, { id: FOREIGN, reference: "DEMO-B", designation: "Écrit depuis A", unit: "u" }]));
    expect(preview.sheets[0].rows.map((row) => [row.row, row.status])).toEqual([[2, "update"], [3, "error"]]);
    expect(preview.sheets[0].rows[1].errors[0]).toContain("n’existe pas dans votre entreprise");
    expect(preview.error_count).toBe(1);
  });

  it("refuses the name of an active role in another company", async () => {
    seed("admin");
    const preview = await previewMergeOneWorkbook(input([{ ...CREATED, labor_role: "Poseur B" }]));
    expect(preview.sheets[0].rows[0]).toMatchObject({ status: "error", errors: [expect.stringContaining("Poseur B")] });
  });

  it("reads the supplier reference of a tariff named by its ID whose article has no reference", async () => {
    const fake = seed("admin");
    const noReference = "30000000-0000-4000-8000-000000000002";
    const supplier = "60000000-0000-4000-8000-000000000001";
    const tariff = "70000000-0000-4000-8000-000000000001";
    fake.tables.products.push(productRow(noReference, TENANT, "x", { reference: null, reference_normalized: null }));
    fake.tables.suppliers.push({ id: supplier, tenant_id: TENANT, name: "Comptoir Démo", is_active: true });
    fake.tables.supplier_catalog_items.push({ id: "80000000-0000-4000-8000-000000000001", tenant_id: TENANT, product_id: noReference,
      supplier_id: supplier, supplier_sku: "CD-20", reference_needs_review: false });
    fake.tables.supplier_pricebook.push({ id: tariff, tenant_id: TENANT, product_id: noReference, supplier_id: supplier,
      supplier_sku: null, unit_price_cents: 175, unit: "u", currency: "EUR", min_quantity: 1, valid_from: "2026-11-01",
      valid_to: "2027-04-30", notes: null, is_active: true, updated_at: "2026-12-01T10:00:00Z", zero_price_kind: null,
      estimate_units_per_purchase_unit: null });
    // As the export writes it: no article reference, the supplier reference's SKU in place of the tariff's empty one.
    const exported: Record<string, string | number | null> = { id: tariff, supplier: "Comptoir Démo", product_reference: "",
      product_designation: "Article x", supplier_sku: "CD-20", unit_price: 1.75, unit: "u", currency: "EUR", min_quantity: 1,
      valid_from: "2026-11-01", valid_to: "2027-04-30", state: "À jour", archived: "non" };
    const preview = await previewMergeOneWorkbook({ version: "4.0", source_name: "export-mergeone.xlsx", sheets: {
      tariffs: { headers: headersOf("tariffs"), rows: [{ row: 2, cells: TARIFF_COLUMNS.map((column) => exported[column.key] ?? null) }] },
    } });
    expect(preview.sheets[0].rows).toEqual([]);
    expect(preview.error_count).toBe(0);
  });

  it("gives the same fingerprint to the same file on the same catalogue", async () => {
    seed("admin");
    const first = await previewMergeOneWorkbook(input([RENAMED, CREATED]));
    const second = await previewMergeOneWorkbook(input([RENAMED, CREATED]));
    expect(first.fingerprint).toBe(second.fingerprint);
    expect(first.change_count).toBe(2);
  });
});

describe("importMergeOneWorkbook", () => {
  it("writes nothing while a line is in error", async () => {
    const fake = seed("admin");
    await expect(importMergeOneWorkbook(input([{ ...RENAMED, id: FOREIGN }])))
      .rejects.toMatchObject({ status: 409, code: "MERGEONE_WORKBOOK_ROWS_IN_ERROR" });
    expect(fake.rpcArgs).toEqual([]);
  });

  it("writes nothing when the file or the catalogue changed since the preview", async () => {
    const fake = seed("admin");
    await expect(importMergeOneWorkbook(input([RENAMED], { preview_fingerprint: "0".repeat(64) })))
      .rejects.toMatchObject({ status: 409, code: "MERGEONE_WORKBOOK_CHANGED" });
    expect(fake.rpcArgs).toEqual([]);
  });

  it("applies the previewed file as one batch, never sending an existing article's reference price", async () => {
    const fake = seed("admin");
    const { fingerprint } = await previewMergeOneWorkbook(input([RENAMED, CREATED]));
    const result = await importMergeOneWorkbook(input([RENAMED, CREATED], { preview_fingerprint: fingerprint }));

    expect(result).toMatchObject({ batch_id: BATCH, updated_products: 1 });
    expect(fake.rpcArgs).toHaveLength(1);
    const [{ name, args }] = fake.rpcArgs;
    expect(name).toBe("import_mergeone_workbook_batch");
    expect(args).toMatchObject({ p_tenant_id: TENANT, p_source_name: "export-mergeone.xlsx" });
    const payload = args.p_payload as { products: Array<Record<string, unknown>> };
    expect(payload.products).toEqual([
      expect.objectContaining({ id: TUBE, is_new: false, expected_updated_at: "2026-12-01T10:00:00.000Z", designation: "Tube renommé" }),
      expect.objectContaining({ is_new: true, reference: "DEMO-NEW", unit_price_cents: 450,
        labor_hours_per_unit: 0, labor_role_id: ROLE, default_k_fo: 1.123456, default_k_mo: 1.001 }),
    ]);
    expect(payload.products[0]).not.toHaveProperty("unit_price_cents");
  });

  it("imports the original 4.0 layout without writing any laying value", async () => {
    const fake = seed("admin");
    const original = input([], { sheets: { articles: {
      headers: LEGACY_ARTICLE_COLUMNS.map((column) => column.header),
      rows: [{ row: 2, cells: [TUBE, "DEMO-TUBE", "Article DEMO-TUBE", null, null, null, null, null, null, "u", 12, "oui"] }],
    } } });
    const preview = await previewMergeOneWorkbook(original);
    expect(preview.sheets[0].rows[0].changes).toEqual([{ field: "Archiver", before: "non", after: "oui" }]);
    await importMergeOneWorkbook({ ...original, preview_fingerprint: preview.fingerprint });
    const { products: [updated] } = fake.rpcArgs[0].args.p_payload as { products: Array<Record<string, unknown>> };
    expect(updated.is_active).toBe(false);
    for (const key of ["labor_hours_per_unit", "labor_role_id", "default_k_fo", "default_k_mo"]) expect(updated).not.toHaveProperty(key);
  });

  it("requires a new preview if the headers change how identical cells are interpreted", async () => {
    const fake = seed("admin", false);
    const file = input([{ ...RENAMED, labor_hours_per_unit: null, archived: null }]);
    const sheet = file.sheets.articles!;
    sheet.headers = LEGACY_ARTICLE_COLUMNS.map((column) => column.header);
    sheet.rows[0].cells = sheet.rows[0].cells.slice(0, sheet.headers.length);
    const { fingerprint } = await previewMergeOneWorkbook(file);
    sheet.headers = headersOf("articles");
    await expect(importMergeOneWorkbook({ ...file, preview_fingerprint: fingerprint }))
      .rejects.toMatchObject({ status: 409, code: "MERGEONE_WORKBOOK_CHANGED" });
    expect(fake.rpcArgs).toEqual([]);
  });

  it("refuses a file that changes nothing", async () => {
    const fake = seed("admin");
    await expect(importMergeOneWorkbook(input([{ ...RENAMED, designation: "Article DEMO-TUBE" }])))
      .rejects.toMatchObject({ status: 409, code: "MERGEONE_WORKBOOK_NOTHING_TO_IMPORT" });
    expect(fake.rpcArgs).toEqual([]);
  });
});
