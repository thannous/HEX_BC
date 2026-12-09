import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

import { ARTICLE_COLUMNS, TARIFF_COLUMNS, headersOf, type ArticleColumnKey } from "@/lib/catalogue/mergeone-workbook-format";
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

const productRow = (id: string, tenantId: string, reference: string, extra: FakeRow = {}): FakeRow => ({
  id, tenant_id: tenantId, reference, reference_normalized: reference.toLowerCase(), designation: `Article ${reference}`,
  supply_type_id: null, product_type: null, material: null, grade: null, dimensions: null, standard: null, unit: "u",
  unit_price_cents: 1200, reference_price_validation_id: "40000000-0000-4000-8000-000000000001", is_active: true,
  updated_at: "2026-12-01T10:00:00.000Z", created_by: ADMIN, ...extra,
});

function seed(role: "admin" | "viewer") {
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
      tenant_catalogue_policies: [], labor_roles: [], estimate_assemblies: [], estimate_assembly_items: [], estimate_assembly_members: [],
      products: [productRow(TUBE, TENANT, "DEMO-TUBE"), productRow(FOREIGN, OTHER_TENANT, "DEMO-B")],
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

const RENAMED = { id: TUBE, reference: "DEMO-TUBE", designation: "Tube renommé", unit: "u", reference_price: "12,00", archived: "non" };
const CREATED = { reference: "DEMO-NEW", designation: "Nouveau", unit: "ml", reference_price: "4,50" };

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
      expect.objectContaining({ is_new: true, reference: "DEMO-NEW", unit_price_cents: 450 }),
    ]);
    expect(payload.products[0]).not.toHaveProperty("unit_price_cents");
  });

  it("refuses a file that changes nothing", async () => {
    const fake = seed("admin");
    await expect(importMergeOneWorkbook(input([{ ...RENAMED, designation: "Article DEMO-TUBE" }])))
      .rejects.toMatchObject({ status: 409, code: "MERGEONE_WORKBOOK_NOTHING_TO_IMPORT" });
    expect(fake.rpcArgs).toEqual([]);
  });
});
