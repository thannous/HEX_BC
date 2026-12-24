import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Retained orchestration coverage adapted BEFORE the atomic batch implementation.
// Read doubles exercise the real prospective preparer. They do not establish SQL
// rollback, RLS, concurrency, audit durability, or receipt integrity: native/E2E do.
vi.mock("@/lib/estimates/server-context", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/estimates/server-context")>(),
  getAuthenticatedContext: vi.fn(),
}));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({
    "x-estimate-draft-lock-session-id": "99999999-9999-4999-8999-999999999999",
  })),
}));
vi.mock("node:crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof import("node:crypto")>();
  return { ...crypto, randomUUID: vi.fn(crypto.randomUUID) };
});

import { persistAtomicEstimateItem } from "@/lib/estimates/atomic-item-creation";
import { executeEstimateBatch } from "@/lib/estimates/batch";
import { POST } from "@/app/api/estimates/[versionId]/batch/route";
import { PATCH as PATCH_ITEMS } from "@/app/api/estimates/[versionId]/items/route";
import { parseEstimateBatchResponse, type EstimateBatchPreview } from "@/lib/estimates/batch-contracts";
import type { BatchOperationInput } from "@/lib/estimates/schemas";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";

const VERSION_ID = "11111111-1111-4111-8111-111111111111";
const ITEM_ID = "22222222-2222-4222-8222-222222222222";
const SECTION_ID = "44444444-4444-4444-8444-444444444444";
const CHILD_ID = "55555555-5555-4555-8555-555555555555";
const TENANT_ID = "66666666-6666-4666-8666-666666666666";
const ACTOR_ID = "77777777-7777-4777-8777-777777777777";
const PROJECT_ID = "88888888-8888-4888-8888-888888888888";
const SESSION_ID = "99999999-9999-4999-8999-999999999999";
const OPERATION_KEY = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const UPDATED_AT = "2026-02-21T10:00:00.000Z";
const OPTIONS = { concurrencyToken: UPDATED_AT, operationKey: OPERATION_KEY };
type Row = Record<string, unknown>;

function line(id = ITEM_ID, position = 1): Row {
  return {
    id, tenant_id: TENANT_ID, version_id: VERSION_ID, parent_id: SECTION_ID,
    item_type: "line", position, title: "Ligne", description: "Description", aid: null,
    quantity: 1, unit_price_ht_cents: 1000, tax_rate_bp: 2000, k_fo: 1,
    h_mo: 0, h_mo_majoration: 1, k_mo: 1, labor_role_id: null,
    h_mo_atelier: null, k_mo_atelier: null, labor_role_atelier_id: null,
    h_mo_chantier: null, k_mo_chantier: null, labor_role_chantier_id: null,
    category_id: null, supply_type_id: null, product_id: null,
    selected_supplier_price_id: null, line_nature: "supply_only",
    pu_ht_cents: 1000, line_total_ht_cents: 1000, line_tax_cents: 200,
    line_total_ttc_cents: 1200, source_provider: "manual", source_job_id: null,
    source_file_name: null, source_page: null, source_metadata: {},
    created_at: UPDATED_AT, updated_at: UPDATED_AT,
    snapshot_pu_ht_cents: null, snapshot_fo_ht_cents: null, snapshot_mo_ht_cents: null,
    snapshot_mo_atelier_ht_cents: null, snapshot_mo_chantier_ht_cents: null,
  };
}

function section(): Row {
  return {
    ...line(SECTION_ID), parent_id: null, item_type: "section", title: "Section",
    description: null, quantity: null, unit_price_ht_cents: null, tax_rate_bp: null,
    k_fo: null, h_mo: null, h_mo_majoration: null, k_mo: null, line_nature: null,
    pu_ht_cents: null, line_total_ht_cents: null, line_tax_cents: null,
    line_total_ttc_cents: null,
  };
}

function readOnlyDatabase() {
  const project = {
    id: PROJECT_ID, tenant_id: TENANT_ID, user_id: ACTOR_ID, is_archived: false,
    name: "Test", reference: null, estimate_reference: null, site_address: null,
    client_name: null, notes: null,
  };
  const version = {
    id: VERSION_ID, tenant_id: TENANT_ID, project_id: PROJECT_ID, status: "draft",
    updated_at: UPDATED_AT, content_revision: 0, max_section_depth: 1,
    margin_mode: "fixed", margin_multiplier: 1, margin_bp: 0, tax_rate_bp: 2000,
    discount_bp: 0, discount_mode: "simple", discount_steps: [], global_coefficient: 1,
    rounding_mode: "none", rounding_step_cents: null, calc_engine_version: 1,
    contractor_role: "principal", total_ht_cents: 1000, total_tax_cents: 200,
    total_ttc_cents: 1200, calc_snapshot_context: null,
    calc_snapshot_content_revision: null, estimate_projects: project,
  };
  const rows: Record<string, Row[]> = {
    estimate_versions: [version], estimate_projects: [project],
    estimate_items: [section(), line()],
    draft_locks: [{ id: SESSION_ID, tenant_id: TENANT_ID, version_id: VERSION_ID,
      user_id: ACTOR_ID, session_id: SESSION_ID, locked_at: UPDATED_AT,
      expires_at: "2099-01-01T00:00:00.000Z" }],
    margin_tiers: [], feature_flags: [], labor_roles: [], estimate_categories: [],
    supply_types: [], products: [], supplier_pricebook: [], estimate_fo_preferences: [],
  };
  const forbiddenWrite = vi.fn(() => { throw new Error("Unexpected direct write"); });
  const equality = vi.fn<(table: string, column: string, value: unknown) => void>();
  const commit = vi.fn<(input: Record<string, unknown>) => Promise<unknown>>();
  const kitTariffs = vi.fn<(input: Record<string, unknown>, supplierPriceId: string) => Promise<unknown>>();
  const otherRpc = async (name: string, input: Record<string, unknown>) => {
    if (name === "get_estimate_batch_receipt") {
      expect(input).toEqual({ p_version_id: version.id, p_operation_key: OPERATION_KEY });
      return { data: null, error: null };
    }
    if (name === "commit_estimate_batch" || name === "atomic_create_estimate_item") return commit(input);
    throw new Error(`Unexpected RPC ${name}`);
  };
  const rpc = vi.fn((name: string, input: Record<string, unknown>, options?: unknown): ReturnType<typeof otherRpc> => {
    if (name === "read_estimate_version_items") {
      expect(options).toEqual({ count: "exact", get: true });
      return read("estimate_items", true).eq("tenant_id", input.p_tenant_id).eq("version_id", input.p_version_id) as never;
    }
    if (name !== "kit_line_valid_tariffs") return otherRpc(name, input);
    return { eq: (column: string, supplierPriceId: string) => {
      expect(column).toBe("supplier_price_id");
      return { maybeSingle: () => kitTariffs(input, supplierPriceId) };
    } } as never;
  });
  const itemReads: string[] = [];
  const beforeItemRange = vi.fn<(start: number) => void>();
  const itemPage = vi.fn((page: { data: Row[] | null; count: number | null; error: unknown }) => page);
  const read = (table: string, counted = false) => {
    let projection = "*";
    let exact = counted;
    if (!(table in rows)) throw new Error(`Unexpected read ${table}`);
    const filters: Array<(row: Row) => boolean> = [];
    let start = 0;
    let end = Number.MAX_SAFE_INTEGER;
    let one = false;
    let required = false;
    const ordering: Array<{ column: string; ascending: boolean }> = [];
    const response = () => {
      if (table === "estimate_items") beforeItemRange(start);
      let found = rows[table].filter((row) => filters.every((filter) => filter(row)));
      const count = found.length;
      if (table === "estimate_items" && start > 0 && start >= count) {
        return { count: null, data: null, error: { code: "PGRST103", message: "Invalid range" } };
      }
      found = [...found].sort((a, b) => {
        for (const order of ordering) {
          const left = a[order.column];
          const right = b[order.column];
          const delta = typeof left === "number" && typeof right === "number"
            ? left - right : String(left).localeCompare(String(right));
          if (delta !== 0) return order.ascending ? delta : -delta;
        }
        return 0;
      }).slice(start, end + 1);
      if (table === "estimate_items" && projection !== "*") {
        found = found.map(row => Object.fromEntries(projection.split(",").map(key => {
          if (key === "kit_metier:source_metadata->kit_metier") {
            const meta = row.source_metadata as Row | undefined;
            return ["kit_metier", meta?.kit_metier ?? null];
          }
          return [key, row[key]];
        })));
      }
      if (counted) return itemPage({ data: structuredClone(found), count, error: null });
      return { data: structuredClone(one ? found[0] ?? null : found), count: exact ? count : null,
        error: required && found.length !== 1
          ? { code: "PGRST116", message: "Missing row" } : null };
    };
    const query = {
      select: (fields = "*", options?: { count: "exact" }) => {
        exact = counted || options?.count === "exact";
        if (table === "estimate_items") {
          projection = fields.replace(/\s+/g, "");
          itemReads.push(projection);
        }
        return query;
      },
      eq: (column: string, value: unknown) => {
        equality(table, column, value);
        filters.push((row) => row[column] === value);
        return query;
      },
      is: (column: string, value: unknown) => { filters.push((row) => row[column] === value); return query; },
      in: (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return query; },
      gt: (column: string, value: string) => { filters.push((row) => String(row[column]) > value); return query; },
      order: (column: string, options?: { ascending?: boolean }) => {
        ordering.push({ column, ascending: options?.ascending !== false }); return query;
      },
      range: (first: number, last: number) => { start = first; end = last; return query; },
      limit: (count: number) => { end = count - 1; return query; },
      abortSignal: () => query,
      single: () => { one = true; required = true; return Promise.resolve(response()); },
      maybeSingle: () => { one = true; return Promise.resolve(response()); },
      then: <T, U>(resolve: (value: ReturnType<typeof response>) => T, reject?: (reason: unknown) => U) =>
        Promise.resolve(response()).then(resolve, reject),
      insert: forbiddenWrite, update: forbiddenWrite, delete: forbiddenWrite, upsert: forbiddenWrite,
    };
    return query;
  };
  const from = vi.fn((table: string) => read(table));
  return { rows, version, from, rpc, commit, kitTariffs, forbiddenWrite, equality, itemReads, beforeItemRange, itemPage };
}

function postDryRun(operations: BatchOperationInput[], token = UPDATED_AT) {
  return POST(new Request(`http://localhost/api/estimates/${VERSION_ID}/batch?dry_run=true`, {
    method: "POST",
    headers: { "content-type": "application/json", "if-match": token },
    body: JSON.stringify({ operations }),
  }), { params: Promise.resolve({ versionId: VERSION_ID }) });
}

describe("executeEstimateBatch", () => {
  const originalBatchLimit = process.env.ESTIMATE_BATCH_MAX_OPERATIONS;
  let db: ReturnType<typeof readOnlyDatabase>;
  const calledFunctions = () => db.rpc.mock.calls.map(([name]) => name);

  beforeEach(() => {
    vi.resetAllMocks();
    delete process.env.ESTIMATE_BATCH_MAX_OPERATIONS;
    db = readOnlyDatabase();
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: db as never, tenantId: TENANT_ID, userId: ACTOR_ID, tenantRole: "engineer",
    });
  });
  afterEach(() => {
    if (originalBatchLimit === undefined) delete process.env.ESTIMATE_BATCH_MAX_OPERATIONS;
    else process.env.ESTIMATE_BATCH_MAX_OPERATIONS = originalBatchLimit;
  });

  it("only requests the kit flag from import metadata for ordinary edits", async () => {
    const input = {
      ...line(), source_metadata: { import: { sheet: "Feuille 8", cell: "J52" } },
      snapshot_gross_ht_cents: 9500, source_file_name: "long-import.xlsx",
    };
    db.rows.estimate_items[1] = input;
    const result = await executeEstimateBatch(VERSION_ID, [
      { op: "update", id: ITEM_ID, data: { title: "Conduite révisée" } },
    ], { ...OPTIONS, dryRun: true });
    expect(result).toMatchObject({ committed: false, results: [{ status: "ok" }],
      preview: { total_ht_cents: { before: 1000, after: 1000 } } });
    expect(db.itemReads).toHaveLength(1);
    expect(db.itemReads[0]).toContain("kit_metier:source_metadata->kit_metier");
    expect(db.itemReads[0]).not.toMatch(/(^|,)(?:\*|source_metadata|source_file_name|snapshot_\w+)(?:,|$)/);
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  it.each([[true, "ok"], ["true", "error"], [false, "error"]] as const)(
    "preserves the section depth rule for a kit marker of %j", async (kit, status) => {
      db.rows.estimate_items.push({
        ...section(), id: CHILD_ID, parent_id: SECTION_ID, position: 2, source_metadata: { kit_metier: kit },
      });
      const result = await executeEstimateBatch(VERSION_ID, [
        { op: "update", id: ITEM_ID, data: { parent_id: CHILD_ID } },
      ], { ...OPTIONS, dryRun: true });
      expect(result.results[0].status).toBe(status);
      expect(db.forbiddenWrite).not.toHaveBeenCalled();
    },
  );

  it("keeps the original composition for the entire batch if a later operation resizes an assembly", async () => {
    db.rows.estimate_items[0].source_metadata = { kit_metier: true, ouvrage_quantity: 0 };
    Object.assign(db.rows.estimate_items[1], { quantity: 0, source_metadata: {
      ouvrage_composition: { quantity: { base: 2.5, factor: 0, applied: 0 } },
    } });
    const result = await executeEstimateBatch(VERSION_ID, [
      { op: "update", id: ITEM_ID, data: { title: "Conduite" } },
      { op: "update", id: SECTION_ID, data: { assembly_quantity: 3 } },
    ], { ...OPTIONS, dryRun: true });
    expect(result).toMatchObject({ committed: false, results: [{ status: "ok" }, { status: "ok" }],
      preview: { total_ht_cents: { before: 0, after: 7500 } } });
    expect(db.itemReads).toEqual(["*"]);
    expect(db.from).not.toHaveBeenCalledWith("estimate_items");
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  function addSecondPage() {
    let lastId = ITEM_ID;
    for (let i = 2; i <= 1000; i++) {
      lastId = "55555555-5555-4555-8555-" + String(i).padStart(12, "0");
      db.rows.estimate_items.push(line(lastId, i));
    }
    Object.assign(db.version, { total_ht_cents: 1_000_000, total_tax_cents: 200_000, total_ttc_cents: 1_200_000 });
    return lastId;
  }

  it("counts a line from the second page once in the estimate before and after the edit", async () => {
    const lastId = addSecondPage();
    const result = await executeEstimateBatch(VERSION_ID, [
      { op: "update", id: lastId, data: { quantity: 3 } },
    ], { ...OPTIONS, dryRun: true });
    expect(result).toMatchObject({
      committed: false, results: [{ status: "ok" }],
      preview: { total_ht_cents: { before: 1_000_000, after: 1_002_000 } },
    });
    expect(db.beforeItemRange.mock.calls).toEqual([[0], [1000]]);
    expect(db.commit).not.toHaveBeenCalled();
  });

  it.each(["insert", "remove"] as const)("keeps a version conflict when another edit changes page two (%s)", async (change) => {
    addSecondPage();
    db.beforeItemRange.mockImplementation((start) => {
      if (start !== 1000) return;
      db.version.updated_at = "2026-02-21T10:00:01.000Z";
      if (change === "insert") db.rows.estimate_items.push(line("66666666-6666-4666-8666-666666666666", 1001));
      else db.rows.estimate_items.pop();
    });
    await expect(executeEstimateBatch(VERSION_ID, [
      { op: "update", id: ITEM_ID, data: { title: "Ligne modifiée" } },
    ], OPTIONS)).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    expect(db.beforeItemRange).toHaveBeenLastCalledWith(1000);
    expect(db.commit).not.toHaveBeenCalled();
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  it("refuses a duplicate row before computing a partial total", async () => {
    db.rows.estimate_items.push(line());
    await expect(executeEstimateBatch(VERSION_ID, [
      { op: "update", id: ITEM_ID, data: { quantity: 3 } },
    ], { ...OPTIONS, dryRun: true })).rejects.toMatchObject({
      status: 503, code: "ESTIMATE_BATCH_READ_UNAVAILABLE",
    });
    expect(db.commit).not.toHaveBeenCalled();
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  type ItemPage = Parameters<typeof db.itemPage>[0];
  it.each<[string, (page: ItemPage) => ItemPage]>([
    ["shorter than its count", (page) => ({ ...page, data: page.data!.slice(0, -1) })],
    ["without a count", (page) => ({ ...page, count: null })],
    ["longer than its count", (page) => ({ ...page, count: page.count! - 1 })],
    ["refused by the database", () => ({ data: null, count: null, error: { code: "57014", message: "timeout" } })],
  ])("saves nothing from a read %s", async (_label, answer) => {
    db.itemPage.mockImplementation(answer);
    for (const data of [{ quantity: 3 }, { assembly_quantity: 3 }]) {
      await expect(executeEstimateBatch(VERSION_ID, [
        { op: "update", id: "quantity" in data ? ITEM_ID : SECTION_ID, data },
      ], OPTIONS)).rejects.toMatchObject({ status: 503, code: "ESTIMATE_BATCH_READ_UNAVAILABLE" });
    }
    expect(db.itemPage).toHaveBeenCalledTimes(2);
    expect(db.commit).not.toHaveBeenCalled();
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  it("previews a description edit without revalidating the retained analysis", async () => {
    db.rows.estimate_items[1].source_job_id = CHILD_ID;
    const result = await executeEstimateBatch(VERSION_ID, [
      { op: "update", id: ITEM_ID, data: { description: "Description modifiée" } },
    ], { ...OPTIONS, dryRun: true });
    expect(result.results[0]).toMatchObject({ status: "ok" });
    expect(db.rpc.mock.calls.map(([name]) => name)).not.toContain("estimate_version_holds_analysis");
  });

  describe("kit line tariffs in the editor batch", () => {
    const productId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const tariffId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    beforeEach(() => {
      Object.assign(db.version, { calc_engine_version: 3, currency: "EUR", sale_coefficient_fo: 1, sale_coefficient_mo: 1,
        gross_ht_cents: 1000, discount_applied_cents: 0, commercial_rounding_cents: 0 });
      Object.assign(db.rows.estimate_items[1], { source_provider: "assembly_library", product_id: productId, unit_code: "ml",
        h_mo_per_unit: 0, pricing_status: "priced", fo_provision: 1, k_fo_manual: true });
      db.rows.products.push({ id: productId, tenant_id: TENANT_ID, reference_transport_mode: null, product_type: null });
      db.rows.supplier_pricebook.push({ id: tariffId, tenant_id: TENANT_ID, product_id: productId, transport_mode: null });
      db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    });

    it("refuses a tariff that expired after the price sources were opened", async () => {
      db.kitTariffs.mockResolvedValue({ data: null, error: null });

      const result = await executeEstimateBatch(VERSION_ID, [{ op: "update", id: ITEM_ID,
        data: { unit_price_ht_cents: 500, selected_supplier_price_id: tariffId } }], OPTIONS);

      expect(result).toMatchObject({ committed: false, results: [{ status: "error", code: "ESTIMATE_KIT_LINE_TARIFF_INVALID" }] });
      expect(db.commit).not.toHaveBeenCalled();
    });

    it.each(["new tariff", "held tariff", "fresh supplier origin"] as const)("refuses a stale price submitted with a %s", async (selection) => {
      if (selection !== "new tariff") {
        Object.assign(db.rows.estimate_items[1], { unit_price_ht_cents: 480, selected_supplier_price_id: tariffId });
      }
      db.kitTariffs.mockResolvedValue({ data: { line_price_cents: 493 }, error: null });

      const result = await executeEstimateBatch(VERSION_ID, [{ op: "update", id: ITEM_ID,
        data: { unit_price_ht_cents: 500, ...(selection === "fresh supplier origin"
          ? { fo_price_origin: { kind: "supplier", source_id: tariffId, selection_id: OPERATION_KEY, transport_mode: null } }
          : { selected_supplier_price_id: tariffId }) } }], OPTIONS);

      expect(result).toMatchObject({ committed: false, results: [{ status: "error", code: "ESTIMATE_KIT_LINE_TARIFF_PRICE_CHANGED",
        message: expect.stringContaining("Rouvrez la source du prix") }] });
      expect(db.commit).not.toHaveBeenCalled();
    });

    it("keeps the frozen cost on a quantity and title edit", async () => {
      Object.assign(db.rows.estimate_items[1], { selected_supplier_price_id: tariffId, unit_price_ht_cents: 480 });

      const result = await executeEstimateBatch(VERSION_ID, [{ op: "update", id: ITEM_ID,
        data: { quantity: 2, title: "Tube adapté" } }], { ...OPTIONS, dryRun: true });

      expect(db.kitTariffs).not.toHaveBeenCalled();
      expect(result).toMatchObject({ preview: { lines: [{ item_id: ITEM_ID, after: { cost_ht_cents: 960 } }] } });
    });
  });

  it("returns validated dry-run previews without applying operations", async () => {
    const before = structuredClone(db.rows);
    const result = await executeEstimateBatch(VERSION_ID, [
      { op: "create", data: { item_type: "section", title: "Nouveau chapitre" } },
      { op: "update", id: ITEM_ID, data: { title: "Prévisualisation" } },
    ], { ...OPTIONS, concurrencyToken: ` ${UPDATED_AT} `, dryRun: true });
    expect(result).toEqual({ committed: false, version: { id: VERSION_ID, updated_at: UPDATED_AT },
      results: [
        { index: 0, op: "create", status: "ok", data: { dry_run: true } },
        { index: 1, op: "update", status: "ok", data: { dry_run: true } },
      ],
      preview: {
        before_basis: "computed",
        lines: [{
          item_id: ITEM_ID,
          before: { pu_ht_cents: 1000, line_total_ht_cents: 1000, cost_ht_cents: 1000 },
          after: { pu_ht_cents: 1000, line_total_ht_cents: 1000, cost_ht_cents: 1000 },
        }],
        total_ht_cents: { before: 1000, after: 1000 },
      },
    });
    expect(db.equality.mock.calls.filter(([table]) => table === "estimate_items")).toEqual([
      ["estimate_items", "tenant_id", TENANT_ID],
      ["estimate_items", "version_id", VERSION_ID],
    ]);
    expect(calledFunctions()).toEqual(["read_estimate_version_items"]);
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
    expect(db.rows).toEqual(before);
  });

  it.each([
    [{ title: "Renommée" }, 1000],
    [{ unit_price_ht_cents: 1200 }, 1200],
  ] as const)("isolates the effect of %j from stale stored amounts", async (data, finalCents) => {
    Object.assign(db.rows.estimate_items[1], { pu_ht_cents: 900, line_total_ht_cents: 900 });
    Object.assign(db.version, { total_ht_cents: 900, total_tax_cents: 180, total_ttc_cents: 1080 });
    const response = await postDryRun([{ op: "update", id: ITEM_ID, data }]);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { preview: {
      before_basis: "computed",
      lines: [{
        item_id: ITEM_ID,
        before: { pu_ht_cents: 1000, line_total_ht_cents: 1000, cost_ht_cents: 1000 },
        after: { pu_ht_cents: finalCents, line_total_ht_cents: finalCents, cost_ht_cents: finalCents },
      }],
      total_ht_cents: { before: 1000, after: finalCents },
    } } });
  });

  it("isolates a v3 rename from stale stored amounts", async () => {
    Object.assign(db.version, { calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1,
      discount_amount_cents: 1, total_ht_cents: 18, total_tax_cents: 0, total_ttc_cents: 18 });
    const priced = { h_mo: null, h_mo_per_unit: 0, unit_code: "u", tax_rate_bp: 0, pricing_status: "priced",
      fo_provision: 1, k_fo_manual: true, unit_price_ht_cents: 3, pu_ht_cents: 9 };
    db.rows.estimate_items = [section(), { ...line(), ...priced, line_total_ht_cents: 9 },
      { ...line(CHILD_ID, 2), ...priced, line_total_ht_cents: 9 }];
    const response = await postDryRun([{ op: "update", id: ITEM_ID, data: { title: "Renommée" } }]);
    expect((await response.json()).data.preview).toEqual({ before_basis: "computed", lines: [{ item_id: ITEM_ID,
      before: { pu_ht_cents: 3, line_total_ht_cents: 2, cost_ht_cents: 3 },
      after: { pu_ht_cents: 3, line_total_ht_cents: 2, cost_ht_cents: 3 } }], total_ht_cents: { before: 5, after: 5 } });
  });

  it("answers an error, not stored amounts, when a read of the starting state fails", async () => {
    const formerRole = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const currentRole = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    Object.assign(db.version, { calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1 });
    db.rows.labor_roles = [
      { id: formerRole, tenant_id: TENANT_ID, user_id: ACTOR_ID, hourly_rate_cents: 600 },
      { id: currentRole, tenant_id: TENANT_ID, user_id: ACTOR_ID, hourly_rate_cents: 400 },
    ];
    db.rows.estimate_items = [section(), { ...line(), h_mo: null, unit_code: "u", pricing_status: "priced", fo_provision: 1,
      k_fo_manual: true, unit_price_ht_cents: 0, h_mo_per_unit: 1, labor_role_id: formerRole, pu_ht_cents: 600, line_total_ht_cents: 600 }];
    // Only the starting state's calculation reads the former role's rate: that read fails as a dropped connection would.
    const read = db.from.getMockImplementation()!;
    db.from.mockImplementation((table: string) => {
      const query = read(table);
      if (table !== "labor_roles") return query;
      const { select, in: filter } = query;
      let rates = false;
      return Object.assign(query, {
        select: (columns?: string) => { rates = columns === "id, tenant_id, user_id, hourly_rate_cents"; return select(); },
        in: (column: string, values: unknown[]) => rates && values.includes(formerRole)
          ? Object.assign(filter(column, values), { then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({ data: null, count: null, error: { code: "08006", message: "connection failure" } }).then(resolve) })
          : filter(column, values),
      });
    });
    const response = await postDryRun([{ op: "update", id: ITEM_ID, data: { labor_role_id: currentRole } }]);
    expect(response.status).not.toBe(200);
    expect(JSON.stringify(await response.json())).not.toContain("before_basis");
  });

  it("previews the initial and committed prices for purchase, coefficient and status edits on a v3 line in a section", async () => {
    Object.assign(db.version, {
      calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1,
      discount_bp: 1000, discount_amount_cents: null, gross_ht_cents: 300,
      total_ht_cents: 270, total_tax_cents: 54, total_ttc_cents: 324,
    });
    const priced = { h_mo: null, h_mo_per_unit: 0, unit_code: "u", pricing_status: "priced",
      fo_provision: 1, k_fo_manual: true };
    db.rows.estimate_items = [section(),
      { ...line(), ...priced, pricing_status: "included", unit_price_ht_cents: 1001, pu_ht_cents: null,
        line_total_ht_cents: 0, line_tax_cents: 0, line_total_ttc_cents: 0 },
      { ...line(CHILD_ID, 2), ...priced, unit_price_ht_cents: 300, pu_ht_cents: 300, line_total_ht_cents: 270 }];
    const operations: BatchOperationInput[] = [
      { op: "update", id: ITEM_ID, data: { unit_price_ht_cents: 1235 } },
      { op: "update", id: ITEM_ID, data: { k_fo: 1.15 } },
      { op: "update", id: ITEM_ID, data: { pricing_status: "priced" } },
    ];
    const response = await postDryRun(operations);
    expect(response.status).toBe(200);
    const payload = await response.json();

    // Persist the actual projections received by the transaction boundary. The
    // native HTTP witness covers the corresponding SQL writer and readback.
    const committedAt = "2026-02-21T10:00:05.000Z";
    const committedToken = { id: VERSION_ID, updated_at: committedAt };
    const receipt = {
      operation_key: OPERATION_KEY, actor_id: ACTOR_ID, version_id: VERSION_ID,
      expected_updated_at: UPDATED_AT, operations, committed_at: committedAt,
    };
    db.commit.mockImplementation(async (input) => {
      expect(input).toMatchObject({
        p_version_id: VERSION_ID, p_operation_key: OPERATION_KEY, p_expected_updated_at: UPDATED_AT,
        p_draft_lock_session_id: SESSION_ID, p_operations: operations, p_created_ids: [],
      });
      for (const projection of input.p_item_updates as Row[]) {
        const row = db.rows.estimate_items.find((item) => item.id === projection.id &&
          item.tenant_id === TENANT_ID && item.version_id === VERSION_ID && item.item_type === "line");
        expect(row).toBeDefined();
        Object.assign(row!, projection);
      }
      const { total_ht_cents, total_tax_cents, total_ttc_cents } = input.p_version_patch as Row;
      const totals = { total_ht_cents, total_tax_cents, total_ttc_cents };
      Object.assign(db.version, totals, { updated_at: committedAt });
      for (const operation of operations) {
        if (operation.op !== "update") throw new Error("Expected a line update");
        Object.assign(db.rows.estimate_items[1], operation.data);
      }
      return { error: null, data: {
        committed: true, version: committedToken, totals, receipt, replayed: false,
        current_version: { ...committedToken, status: "draft" },
        results: operations.map(({ op }, index) => ({ index, op, status: "ok", data: { item: db.rows.estimate_items[1] } })),
      } };
    });
    const written = await executeEstimateBatch(VERSION_ID, operations, OPTIONS);
    const saved = db.rows.estimate_items[1];
    expect(written).toEqual({
      committed: true, version: committedToken, receipt, replayed: false,
      current_version: { ...committedToken, status: "draft" },
      totals: { total_ht_cents: db.version.total_ht_cents, total_tax_cents: db.version.total_tax_cents,
        total_ttc_cents: db.version.total_ttc_cents },
      results: operations.map(({ op }, index) => ({ index, op, status: "ok", data: { item: saved } })),
    });
    expect(payload.data.preview).toEqual({
      before_basis: "computed",
      lines: [{
        item_id: ITEM_ID,
        before: { pu_ht_cents: null, line_total_ht_cents: 0, cost_ht_cents: 0 },
        after: { pu_ht_cents: saved.pu_ht_cents, line_total_ht_cents: saved.line_total_ht_cents, cost_ht_cents: 1420 },
      }],
      total_ht_cents: { before: 270, after: db.version.total_ht_cents },
    });
  });

  it("uses stored before amounts for every line when the batch repairs an invalid v3 labor role", async () => {
    const formerRole = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
    const currentRole = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
    Object.assign(db.version, {
      calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1,
      total_ht_cents: 870, total_tax_cents: 174, total_ttc_cents: 1044,
    });
    db.rows.labor_roles = [
      { id: formerRole, tenant_id: TENANT_ID, user_id: CHILD_ID, hourly_rate_cents: 600 },
      { id: currentRole, tenant_id: TENANT_ID, user_id: ACTOR_ID, hourly_rate_cents: 400 },
    ];
    const priced = { h_mo: null, unit_code: "u", pricing_status: "priced", fo_provision: 1, k_fo_manual: true };
    db.rows.estimate_items = [section(),
      { ...line(), ...priced, unit_price_ht_cents: 0, h_mo_per_unit: 1, labor_role_id: formerRole,
        pu_ht_cents: 630, line_total_ht_cents: 600 },
      { ...line(CHILD_ID, 2), ...priced, unit_price_ht_cents: 300, h_mo_per_unit: 0,
        pu_ht_cents: 270, line_total_ht_cents: 270 }];
    const operations: BatchOperationInput[] = [
      { op: "update", id: ITEM_ID, data: { labor_role_id: currentRole } },
      { op: "update", id: CHILD_ID, data: { title: "Ligne renommée" } },
    ];
    const response = await postDryRun(operations);
    expect(response.status).toBe(200);
    const payload = await response.json();
    expect(payload.data.preview).toEqual({
      before_basis: "stored",
      lines: [
        { item_id: ITEM_ID, before: { pu_ht_cents: 630, line_total_ht_cents: 600 },
          after: { pu_ht_cents: 400, line_total_ht_cents: 400, cost_ht_cents: 400 } },
        { item_id: CHILD_ID, before: { pu_ht_cents: 270, line_total_ht_cents: 270 },
          after: { pu_ht_cents: 300, line_total_ht_cents: 300, cost_ht_cents: 300 } },
      ],
      total_ht_cents: { before: 870, after: 700 },
    });
    expect(parseEstimateBatchResponse(payload.data, {
      versionId: VERSION_ID, expectedUpdatedAt: UPDATED_AT, dryRun: true, operations,
    })).toEqual(payload.data);
    expect(calledFunctions()).toEqual(["read_estimate_version_items"]);
    db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    await expect(executeEstimateBatch(VERSION_ID, operations, OPTIONS)).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
    expect(db.commit).toHaveBeenCalledWith(expect.objectContaining({
      p_version_id: VERSION_ID, p_expected_updated_at: UPDATED_AT, p_operations: operations,
      p_item_updates: expect.arrayContaining([expect.objectContaining({ id: ITEM_ID, line_total_ht_cents: 400 })]),
      p_version_patch: expect.objectContaining({ total_ht_cents: 700 }),
    }));
  });

  it.each([
    ["a discount", { discount_amount_cents: 1 }, 2],
    // No discount: the commercial rounding alone (6 rounded down to 5) leaves a cent to allocate.
    ["a commercial rounding", { rounding_mode: "down", rounding_step_cents: 5 }, 0],
  ] as const)("uses the same v3 cent allocation in previews and commits when a created line ties an existing line under %s", async (_case, reduction, totalBefore) => {
    Object.assign(db.version, {
      calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1,
      total_ht_cents: 2, total_tax_cents: 0, total_ttc_cents: 2, ...reduction,
    });
    const priced = { h_mo: null, h_mo_per_unit: 0, unit_code: "u", tax_rate_bp: 0, pricing_status: "priced",
      fo_provision: 1, k_fo_manual: true };
    db.rows.estimate_items = [section(),
      { ...line(), ...priced, unit_price_ht_cents: 3, pu_ht_cents: 3, line_total_ht_cents: 2,
        line_tax_cents: 0, line_total_ttc_cents: 2 }];
    // Independent UUID draws would fall on opposite sides of ITEM_ID in the allocator.
    vi.mocked(randomUUID)
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
      .mockReturnValueOnce("ffffffff-ffff-4fff-bfff-ffffffffffff");
    const operations: BatchOperationInput[] = [
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "Ligne créée",
        quantity: 1, unit_price_ht_cents: 3, tax_rate_bp: 0, k_fo: 1, k_fo_manual: true, unit_code: "u" } },
    ];
    const previewed = await executeEstimateBatch(VERSION_ID, operations, { dryRun: true, concurrencyToken: UPDATED_AT });
    db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    await expect(executeEstimateBatch(VERSION_ID, operations, OPTIONS)).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
    const commit = db.commit.mock.calls[0][0];
    expect(commit).toMatchObject({ p_version_id: VERSION_ID, p_expected_updated_at: UPDATED_AT, p_operations: operations });
    const [{ id }] = commit.p_created_ids as { id: string }[];
    const written = (commit.p_item_updates as Row[]).find((row) => row.id === id);
    expect(written?.line_total_ht_cents).toBeGreaterThanOrEqual(2);
    expect(previewed).toMatchObject({ preview: {
      lines: [{ create_index: 0, before: null, after: {
        pu_ht_cents: 3, line_total_ht_cents: written?.line_total_ht_cents, cost_ht_cents: 3,
      } }],
      total_ht_cents: { before: totalBefore, after: 5 },
    } });
    const valid = parseEstimateBatchResponse(previewed, {
      versionId: VERSION_ID, expectedUpdatedAt: UPDATED_AT, dryRun: true, operations,
    });
    expect(valid).toEqual(previewed);
  });

  it("reuses v3 creation UUIDs only for the same version, token, canonical batch and operation index", async () => {
    Object.assign(db.version, {
      calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1, discount_amount_cents: 1,
    });
    db.rows.estimate_items = [section()];
    db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    const creation = { item_type: "line", parent_id: SECTION_ID, title: "Raccord", quantity: 1,
      unit_price_ht_cents: 3, k_fo: 1, k_fo_manual: true, unit_code: "u" } as const;

    async function preparedIds(firstLine: Extract<BatchOperationInput, { op: "create" }>["data"] = creation) {
      const operations: BatchOperationInput[] = [
        { op: "create", data: firstLine },
        { op: "create", data: creation },
      ];
      await expect(executeEstimateBatch(db.version.id, operations, {
        ...OPTIONS, concurrencyToken: db.version.updated_at,
      })).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
      const args = db.commit.mock.lastCall?.[0];
      expect(args).toMatchObject({ p_version_id: db.version.id, p_expected_updated_at: db.version.updated_at });
      return args?.p_created_ids as { id: string; index: number }[];
    }
    const previous = await preparedIds();
    expect(previous.map((entry) => entry.index)).toEqual([0, 1]);
    expect(previous[0].id).not.toBe(previous[1].id);
    for (const { id } of previous) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
    expect(await preparedIds({ ...creation, title: " Raccord " })).toEqual(previous);
    const changedContent = await preparedIds({ ...creation, unit_price_ht_cents: 4 });

    db.version.updated_at = "2026-02-21T10:00:01.000Z";
    const changedToken = await preparedIds();
    db.version.updated_at = UPDATED_AT;
    db.version.id = "11111111-1111-4111-8111-111111111112";
    db.rows.estimate_items[0].version_id = db.version.id;
    db.rows.draft_locks[0].version_id = db.version.id;
    const changedVersion = await preparedIds();

    const allIds = [...previous, ...changedContent, ...changedToken, ...changedVersion].map(({ id }) => id);
    expect(new Set(allIds).size).toBe(allIds.length);
  });

  it("excludes lines only reordered even when they tie for a v3 discount cent", async () => {
    Object.assign(db.version, {
      calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1,
      discount_amount_cents: 1, total_ht_cents: 5, total_tax_cents: 0, total_ttc_cents: 5,
    });
    const priced = { h_mo: null, h_mo_per_unit: 0, unit_code: "u", tax_rate_bp: 0,
      pricing_status: "priced", fo_provision: 1, k_fo_manual: true, unit_price_ht_cents: 3, pu_ht_cents: 3 };
    db.rows.estimate_items = [section(),
      { ...line(), ...priced, line_total_ht_cents: 2 },
      { ...line(CHILD_ID, 2), ...priced, line_total_ht_cents: 3 }];
    const operations: BatchOperationInput[] = [
      { op: "reorder", data: { parent_id: SECTION_ID, ordered_ids: [CHILD_ID, ITEM_ID] } },
    ];
    const response = await postDryRun(operations);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: {
      results: [{ index: 0, op: "reorder", status: "ok", data: { dry_run: true } }],
      preview: { before_basis: "computed", lines: [], total_ht_cents: { before: 5, after: 5 } },
    } });
    db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    await expect(executeEstimateBatch(VERSION_ID, operations, OPTIONS)).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
    expect(db.commit.mock.calls[0][0]).toMatchObject({
      p_operations: operations,
      p_item_updates: [
        { id: CHILD_ID, line_total_ht_cents: 3 },
        { id: ITEM_ID, line_total_ht_cents: 2 },
      ],
    });
  });

  it("returns each component deleted with its section, including a line created in the same batch", async () => {
    db.rows.estimate_items.push(line(CHILD_ID, 2));
    Object.assign(db.version, { total_ht_cents: 2000, total_tax_cents: 400, total_ttc_cents: 2400 });
    const operations: BatchOperationInput[] = [
      { op: "update", id: ITEM_ID, data: { unit_price_ht_cents: 2000 } },
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, quantity: 1, unit_price_ht_cents: 3000 } },
      { op: "delete", id: SECTION_ID },
    ];
    const result = await executeEstimateBatch(VERSION_ID, operations, { ...OPTIONS, dryRun: true });
    const before = { pu_ht_cents: 1000, line_total_ht_cents: 1000, cost_ht_cents: 1000 };
    expect(result).toMatchObject({ preview: {
      lines: [
        { item_id: ITEM_ID, before, after: null },
        { create_index: 1, before: null, after: null },
        { item_id: CHILD_ID, before, after: null },
      ],
      total_ht_cents: { before: 2000, after: 0 },
    } });
    expect(parseEstimateBatchResponse(result, {
      versionId: VERSION_ID, expectedUpdatedAt: UPDATED_AT, dryRun: true, operations,
    })).toEqual(result);
  });

  it.each([
    ["no page lock", 409, "LOCK_REQUIRED"],
    ["a stale token", 409, "VERSION_CONFLICT"],
    ["an issued version", 403, "READ_ONLY"],
    ["an archived project", 409, "CONFLICT"],
    ["the retired engine", 404, "NOT_FOUND"],
  ])("returns an error envelope without amounts for %s", async (scenario, status, code) => {
    if (scenario === "no page lock") db.rows.draft_locks = [];
    if (scenario === "an issued version") db.version.status = "sent";
    if (scenario === "an archived project") db.version.estimate_projects.is_archived = true;
    if (scenario === "the retired engine") db.version.calc_engine_version = 2;
    const response = await postDryRun([{ op: "update", id: ITEM_ID, data: { quantity: 2 } }],
      scenario === "a stale token" ? "2026-02-21T09:00:00.000Z" : UPDATED_AT);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ ok: false, error: {
      code, message: expect.any(String),
      ...(scenario === "no page lock" ? { details: { lock: null } } : {}),
    } });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  it("returns the failed simulation operation and no partial amounts", async () => {
    const response = await postDryRun([
      { op: "update", id: ITEM_ID, data: { quantity: 2 } },
      { op: "delete", id: CHILD_ID },
      { op: "delete", id: ITEM_ID },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true, data: { committed: false, version: { id: VERSION_ID, updated_at: UPDATED_AT }, results: [
        { index: 0, op: "update", status: "ok", data: { rolled_back: true } },
        { index: 1, op: "delete", status: "error", code: "NOT_FOUND", message: "Élément de chiffrage introuvable." },
      ] },
    });
    expect(calledFunctions()).toEqual(["read_estimate_version_items"]);
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  it("does not fall back to separate mutations when the commit loses the race", async () => {
    db.commit.mockResolvedValue({ data: null,
      error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    await expect(executeEstimateBatch(VERSION_ID, [{ op: "delete", id: ITEM_ID }], OPTIONS))
      .rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
    expect(db.commit).toHaveBeenCalledTimes(1);
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  async function assertPreflightRefusal(operations: BatchOperationInput[]) {
    const before = structuredClone(db.rows);
    const result = await executeEstimateBatch(VERSION_ID, operations, OPTIONS);
    expect(result).toMatchObject({ committed: false, version: { id: VERSION_ID, updated_at: UPDATED_AT },
      results: [
        { index: 0, op: operations[0].op, status: "ok", data: { rolled_back: true } },
        { index: 1, op: operations[1].op, status: "error", code: "NOT_FOUND" },
      ] });
    expect(result.results).toHaveLength(2);
    expect(db.commit).not.toHaveBeenCalled();
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
    expect(db.rows).toEqual(before);
  }

  it("preserves deleted rows and descendants when a later operation is invalid", async () => {
    db.rows.estimate_items.push(line(CHILD_ID, 2));
    await assertPreflightRefusal([
      { op: "delete", id: SECTION_ID },
      { op: "update", id: CHILD_ID, data: { title: "Descendant supprimé dans le plan" } },
    ]);
  });

  it("reports a deferred analysis refusal returned by the commit RPC", async () => {
    db.commit.mockResolvedValue({ data: null, error: { code: "M0A01", message: "scoped refusal" } });
    await expect(executeEstimateBatch(VERSION_ID, [{ op: "create", data: { item_type: "section", title: "Lot" } }], OPTIONS))
      .rejects.toMatchObject({ status: 400, code: "ESTIMATE_ANALYSIS_OUT_OF_SCOPE",
        message: "Cette version du devis ne détient pas cette analyse." });
  });

  // Replaces the old expectation that a failed compensation still proves false.
  it("does not claim committed=false when the commit transport has an unknown outcome", async () => {
    db.commit.mockRejectedValue(new Error("Connection closed after dispatch"));
    await expect(executeEstimateBatch(VERSION_ID, [{ op: "delete", id: ITEM_ID }], OPTIONS))
      .rejects.toMatchObject({ status: 503, code: "BATCH_OUTCOME_UNKNOWN" });
    expect(db.commit).toHaveBeenCalledTimes(1);
    expect(db.forbiddenWrite).not.toHaveBeenCalled();
  });

  // Without the revision, the editor read the whole estimate again after every save (5 Mo for 2 031 items) only
  // to learn this number. Failure modes: a revision from another state of the version; a commit reported as
  // failed, or as unknown, because this read failed; server-side copies paying a read they do not use.
  describe("content revision of a committed batch", () => {
    const COMMITTED_AT = "2026-02-21T10:00:05.000Z";
    const operations: BatchOperationInput[] = [{ op: "update", id: ITEM_ID, data: { title: "Titre enregistré" } }];
    const commitAt = (after: { updated_at: string; content_revision: number }) => {
      db.commit.mockImplementation(async () => {
        // The transaction has moved the version before the function reads it back.
        Object.assign(db.version, after);
        return {
          data: {
            committed: true,
            results: [{ index: 0, op: "update", status: "ok", data: { item: { ...line(), title: "Titre enregistré" } } }],
            version: { id: VERSION_ID, updated_at: COMMITTED_AT },
            totals: { total_ht_cents: 1000, total_tax_cents: 200, total_ttc_cents: 1200 },
            receipt: {
              operation_key: OPERATION_KEY, actor_id: ACTOR_ID, version_id: VERSION_ID,
              expected_updated_at: UPDATED_AT, operations, committed_at: COMMITTED_AT,
            },
            replayed: false,
            current_version: { id: VERSION_ID, updated_at: COMMITTED_AT, status: "draft" },
          },
          error: null,
        };
      });
    };
    const HTTP_OPTIONS = { ...OPTIONS, currentContentRevision: true };

    it("returns the revision of the version it committed", async () => {
      commitAt({ updated_at: COMMITTED_AT, content_revision: 7 });
      const result = await executeEstimateBatch(VERSION_ID, operations, HTTP_OPTIONS);
      expect(result).toMatchObject({
        committed: true, version: { id: VERSION_ID, updated_at: COMMITTED_AT },
        current_version: { id: VERSION_ID, updated_at: COMMITTED_AT, status: "draft", content_revision: 7 },
      });
      expect(db.forbiddenWrite).not.toHaveBeenCalled();
    });

    it("leaves the revision out when the version has moved again since the commit", async () => {
      commitAt({ updated_at: "2026-02-21T10:00:09.000Z", content_revision: 8 });
      const result = await executeEstimateBatch(VERSION_ID, operations, HTTP_OPTIONS);
      expect(result).toMatchObject({ committed: true, current_version: { updated_at: COMMITTED_AT } });
      expect(result.committed && "content_revision" in result.current_version).toBe(false);
    });

    it("still acknowledges the commit when the revision cannot be read", async () => {
      commitAt({ updated_at: COMMITTED_AT, content_revision: 7 });
      const read = db.from.getMockImplementation()!;
      let committed = false;
      db.commit.mockImplementation(((previous) => async (input: Record<string, unknown>) => {
        const response = await previous!(input);
        committed = true;
        return response;
      })(db.commit.getMockImplementation()));
      db.from.mockImplementation((table: string) => {
        if (committed && table === "estimate_versions") throw new Error("Connection closed");
        return read(table);
      });
      const result = await executeEstimateBatch(VERSION_ID, operations, HTTP_OPTIONS);
      expect(result).toMatchObject({ committed: true, current_version: { updated_at: COMMITTED_AT } });
      expect(result.committed && "content_revision" in result.current_version).toBe(false);
    });

    it("still acknowledges the commit when the version is no longer readable", async () => {
      commitAt({ updated_at: COMMITTED_AT, content_revision: 7 });
      // The read finds no row once the batch has committed (access withdrawn in between).
      db.commit.mockImplementation(((previous) => async (input: Record<string, unknown>) => {
        const response = await previous!(input);
        db.rows.estimate_versions = [];
        return response;
      })(db.commit.getMockImplementation()));
      const result = await executeEstimateBatch(VERSION_ID, operations, HTTP_OPTIONS);
      expect(result).toMatchObject({ committed: true, current_version: { updated_at: COMMITTED_AT } });
      expect(result.committed && "content_revision" in result.current_version).toBe(false);
    });

    it("reads nothing more for a caller that does not ask for the revision", async () => {
      commitAt({ updated_at: COMMITTED_AT, content_revision: 7 });
      let readsAfterCommit = 0;
      const read = db.from.getMockImplementation()!;
      db.commit.mockImplementation(((previous) => async (input: Record<string, unknown>) => {
        const response = await previous!(input);
        db.from.mockImplementation((table: string) => { readsAfterCommit += 1; return read(table); });
        return response;
      })(db.commit.getMockImplementation()));
      const result = await executeEstimateBatch(VERSION_ID, operations, OPTIONS);
      expect(result).toMatchObject({ committed: true });
      expect(result.committed && "content_revision" in result.current_version).toBe(false);
      expect(readsAfterCommit).toBe(0);
    });
  });

  // SET-C01: a tiered margin prices every line of a v1 draft from the cost of the whole draft.
  describe("v1 tiered margin", () => {
    const OTHER_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const tiered = () => {
      Object.assign(db.version, { margin_mode: "tiered", tax_rate_bp: 0, total_ht_cents: 1100, total_tax_cents: 0, total_ttc_cents: 1100 });
      db.rows.margin_tiers = [
        { id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", tenant_id: TENANT_ID, threshold_cents: 0, multiplier: 1.3, position: 0 },
        { id: "ffffffff-ffff-4fff-8fff-ffffffffffff", tenant_id: TENANT_ID, threshold_cents: 1000, multiplier: 1.1, position: 1 },
      ];
      // Two lines of 500 cost each sit exactly at the 1 000 threshold: both are stored at 1.1.
      db.rows.estimate_items = [section(),
        { ...line(ITEM_ID, 1), unit_price_ht_cents: 500, tax_rate_bp: 0, pu_ht_cents: 550, line_total_ht_cents: 550, line_tax_cents: 0, line_total_ttc_cents: 550 },
        { ...line(OTHER_ID, 2), unit_price_ht_cents: 500, tax_rate_bp: 0, pu_ht_cents: 550, line_total_ht_cents: 550, line_tax_cents: 0, line_total_ttc_cents: 550 },
      ];
      db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    };
    const sent = async (operations: BatchOperationInput[]) => {
      await expect(executeEstimateBatch(VERSION_ID, operations, OPTIONS)).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
      const input = db.commit.mock.calls[0][0] as { p_item_updates: Array<Record<string, unknown>>; p_version_patch: Record<string, unknown> };
      return { lines: Object.fromEntries(input.p_item_updates.map((update) => [update.id, update.line_total_ht_cents])), total: input.p_version_patch.total_ht_cents };
    };

    it("re-prices the untouched line when an edit moves the draft below the threshold", async () => {
      tiered();
      // 500 + 499 = 999 < 1 000: both lines leave 1.1 for 1.3, and the stored lines add up to the stored total.
      expect(await sent([{ op: "update", id: OTHER_ID, data: { unit_price_ht_cents: 499 } }]))
        .toEqual({ lines: { [ITEM_ID]: 650, [OTHER_ID]: 649 }, total: 1299 });
    });

    it("leaves an untouched line alone when the tier does not change", async () => {
      tiered();
      expect(await sent([{ op: "update", id: OTHER_ID, data: { unit_price_ht_cents: 600 } }]))
        .toEqual({ lines: { [OTHER_ID]: 660 }, total: 1210 });
    });

    it("projects only the written lines under a fixed margin", async () => {
      tiered();
      Object.assign(db.version, { margin_mode: "fixed", margin_multiplier: 1.3 });
      expect(await sent([{ op: "update", id: OTHER_ID, data: { unit_price_ht_cents: 499 } }]))
        .toEqual({ lines: { [OTHER_ID]: 649 }, total: 1299 });
    });

    // The single-line creation (POST /items) prices the draft the same way.
    const created = async () => {
      // One line of 500 cost sits below the 1 000 threshold at 1.3; a second line of 500 reaches it.
      db.rows.estimate_items = [section(), db.rows.estimate_items[1]];
      Object.assign(db.rows.estimate_items[1], { pu_ht_cents: 650, line_total_ht_cents: 650, line_total_ttc_cents: 650 });
      await expect(persistAtomicEstimateItem({
        supabase: { from: db.from, rpc: db.rpc } as never, tenantId: TENANT_ID, projectUserId: ACTOR_ID,
        versionId: VERSION_ID, expectedUpdatedAt: UPDATED_AT, draftLockSessionId: SESSION_ID,
        item: { id: OTHER_ID, parent_id: SECTION_ID, item_type: "line",
          position: 2, title: "Ligne ajoutée", quantity: 1, unit_price_ht_cents: 500, tax_rate_bp: 0 },
      })).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
      const input = db.commit.mock.calls[0][0] as {
        p_item: Record<string, unknown>; p_item_updates: Array<Record<string, unknown>>; p_version_patch: Record<string, unknown>;
      };
      return { item: input.p_item.line_total_ht_cents,
        lines: Object.fromEntries(input.p_item_updates.map((update) => [update.id, update.line_total_ht_cents])),
        total: input.p_version_patch.total_ht_cents };
    };

    it("re-prices the existing line when a created line moves the draft to the next tier", async () => {
      tiered();
      expect(await created()).toEqual({ item: 550, lines: { [ITEM_ID]: 550 }, total: 1100 });
    });

    it("sends no other projection with a created line under a fixed margin", async () => {
      tiered();
      Object.assign(db.version, { margin_mode: "fixed", margin_multiplier: 1.3 });
      expect(await created()).toEqual({ item: 650, lines: {}, total: 1300 });
    });

    // The direct route (PATCH /items, also used by price suggestions) prices the draft the same way.
    const COMMITTED_AT = "2026-02-21T10:00:05.000Z";
    const patchItems = async (body: Record<string, unknown>) => {
      // The columns the response contract of the route reads on a persisted line.
      for (const item of db.rows.estimate_items) {
        Object.assign(item, { h_mo_per_unit: null, h_mo_atelier_per_unit: null, h_mo_chantier_per_unit: null,
          unit_code: null, pricing_status: "priced", snapshot_gross_ht_cents: null, snapshot_gross_fo_ht_cents: null });
      }
      vi.mocked(randomUUID).mockReturnValue(OPERATION_KEY);
      const response = await PATCH_ITEMS(new Request(`http://localhost/api/estimates/${VERSION_ID}/items`, {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ versionId: VERSION_ID }) });
      const payload = await response.json() as { data?: { item: Row; version: Row }; error?: { code: string; message: string } };
      const stored = db.rows.estimate_items.filter((item) => item.item_type === "line");
      return { status: response.status, payload,
        lines: Object.fromEntries(stored.map((item) => [item.id, item.line_total_ht_cents])),
        storedLinesSum: stored.reduce((sum, item) => sum + Number(item.line_total_ht_cents), 0),
        totalHt: db.version.total_ht_cents };
    };
    /** The direct writes of the route (a fixed-margin line edit), applied to the stored rows. */
    const allowDirectItemWrites = () => {
      const read = db.from.getMockImplementation()!;
      db.from.mockImplementation(((table: string) => {
        const query = read(table);
        if (table !== "estimate_items") return query;
        return { ...query, update: (patch: Row) => {
          const target = { ...query, eq: (column: string, value: unknown) => {
            if (column === "id") Object.assign(db.rows.estimate_items.find((item) => item.id === value)!, patch);
            query.eq(column, value);
            return target;
          } };
          return target;
        } };
      }) as never);
    };

    const KIT_PRODUCT_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const KIT_TARIFF_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    function kitLine() {
      allowDirectItemWrites();
      Object.assign(db.version, { currency: "EUR" });
      Object.assign(db.rows.estimate_items[1], { source_provider: "assembly_library", product_id: KIT_PRODUCT_ID, description: "ml" });
      db.rows.products.push({ id: KIT_PRODUCT_ID, tenant_id: TENANT_ID });
      db.rows.supplier_pricebook.push({ id: KIT_TARIFF_ID, tenant_id: TENANT_ID });
    }

    it("refuses the tariff chosen yesterday when PATCH /items saves the kit line today", async () => {
      kitLine();
      const requestDay = "2026-12-10";
      vi.setSystemTime(new Date(`${requestDay}T08:00:00Z`));
      db.kitTariffs.mockResolvedValue({ data: null, error: null });
      try {
        const result = await patchItems({ id: ITEM_ID, selected_supplier_price_id: KIT_TARIFF_ID, unit_price_ht_cents: 500 });

        expect([result.status, result.payload.error?.code]).toEqual([400, "ESTIMATE_KIT_LINE_TARIFF_INVALID"]);
        expect(db.kitTariffs).toHaveBeenCalledExactlyOnceWith({ p_tenant_id: TENANT_ID, p_product_id: KIT_PRODUCT_ID,
          p_line_unit: "ml", p_currency: "EUR", p_on: requestDay }, KIT_TARIFF_ID);
        expect(db.rows.estimate_items[1]).toMatchObject({ selected_supplier_price_id: null, unit_price_ht_cents: 1000 });
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(["new", "held"] as const)("writes the current converted price in PATCH /items when selecting a %s tariff", async (selection) => {
      kitLine();
      if (selection === "held") {
        Object.assign(db.rows.estimate_items[1], { unit_price_ht_cents: 480, selected_supplier_price_id: KIT_TARIFF_ID });
      }
      db.kitTariffs.mockResolvedValue({ data: { line_price_cents: 493 }, error: null });

      const result = await patchItems({ id: ITEM_ID, selected_supplier_price_id: KIT_TARIFF_ID, unit_price_ht_cents: 500 });

      expect(result.status).toBe(200);
      expect(result.payload.data?.item).toMatchObject({ selected_supplier_price_id: KIT_TARIFF_ID, unit_price_ht_cents: 493 });
      expect(db.rows.estimate_items[1].unit_price_ht_cents).toBe(493);
    });

    it("keeps the saved price when PATCH /items edits a kit line holding an expired tariff", async () => {
      kitLine();
      Object.assign(db.rows.estimate_items[1], { selected_supplier_price_id: KIT_TARIFF_ID, unit_price_ht_cents: 500 });

      const result = await patchItems({ id: ITEM_ID, quantity: 2, title: "Tube adapté" });

      expect(result.status).toBe(200);
      expect(result.payload.data?.item).toMatchObject({ quantity: 2, title: "Tube adapté", selected_supplier_price_id: KIT_TARIFF_ID,
        unit_price_ht_cents: 500 });
      expect(db.kitTariffs).not.toHaveBeenCalled();
    });

    /** A database double that applies what the batch commit sends, as the SQL writer does. */
    const commitApplies = () => {
      db.commit.mockImplementation(async (input) => {
        const operations = input.p_operations as BatchOperationInput[];
        const byId = new Map(db.rows.estimate_items.map((item) => [item.id, item]));
        for (const operation of operations) {
          if (operation.op === "update") Object.assign(byId.get(operation.id)!, operation.data);
        }
        for (const projection of input.p_item_updates as Row[]) Object.assign(byId.get(String(projection.id))!, projection);
        Object.assign(db.version, input.p_version_patch, { updated_at: COMMITTED_AT });
        const totals = input.p_version_patch as Record<string, number>;
        return { data: {
          committed: true,
          results: operations.map((operation, index) => ({ index, op: operation.op, status: "ok",
            data: { item: byId.get((operation as { id: string }).id) } })),
          version: { id: VERSION_ID, updated_at: COMMITTED_AT },
          totals: { total_ht_cents: totals.total_ht_cents, total_tax_cents: totals.total_tax_cents,
            total_ttc_cents: totals.total_ttc_cents },
          receipt: { operation_key: input.p_operation_key, actor_id: ACTOR_ID, version_id: VERSION_ID,
            expected_updated_at: UPDATED_AT, operations, committed_at: COMMITTED_AT },
          replayed: false,
          current_version: { id: VERSION_ID, updated_at: COMMITTED_AT, status: "draft" },
        }, error: null };
      });
    };

    it("re-prices every line and the footer when PATCH /items moves the draft below the threshold", async () => {
      tiered();
      commitApplies();
      const result = await patchItems({ id: OTHER_ID, unit_price_ht_cents: 499 });
      expect(result.status, JSON.stringify(result.payload)).toBe(200);
      // 500 + 499 = 999 < 1 000: both lines leave 1.1 for 1.3, and the stored lines add up to the stored total.
      expect(result.payload.data?.item).toMatchObject({ id: OTHER_ID, unit_price_ht_cents: 499, line_total_ht_cents: 649 });
      expect(result.payload.data?.version).toMatchObject({ id: VERSION_ID, updated_at: COMMITTED_AT });
      expect(result.lines).toEqual({ [ITEM_ID]: 650, [OTHER_ID]: 649 });
      expect([result.storedLinesSum, result.totalHt]).toEqual([1299, 1299]);
      expect(db.forbiddenWrite).not.toHaveBeenCalled();
    });

    it("re-prices every line when PATCH /items moves the draft up to the next tier", async () => {
      tiered();
      // One line of 500 and one of 499: 999 at 1.3. Raising the second to 500 reaches the 1 000 threshold.
      Object.assign(db.rows.estimate_items[1], { pu_ht_cents: 650, line_total_ht_cents: 650, line_total_ttc_cents: 650 });
      Object.assign(db.rows.estimate_items[2], { unit_price_ht_cents: 499, pu_ht_cents: 649, line_total_ht_cents: 649,
        line_total_ttc_cents: 649 });
      Object.assign(db.version, { total_ht_cents: 1299, total_ttc_cents: 1299 });
      commitApplies();
      const result = await patchItems({ id: OTHER_ID, unit_price_ht_cents: 500 });
      expect(result.status, JSON.stringify(result.payload)).toBe(200);
      expect(result.payload.data?.item).toMatchObject({ line_total_ht_cents: 550 });
      expect(result.lines).toEqual({ [ITEM_ID]: 550, [OTHER_ID]: 550 });
      expect([result.storedLinesSum, result.totalHt]).toEqual([1100, 1100]);
    });

    it("answers the refusal of the edit by its own error, with nothing written", async () => {
      tiered();
      commitApplies();
      // An engine 3 column on an engine 1 line: the batch writer refuses it by name.
      const result = await patchItems({ id: OTHER_ID, unit_price_ht_cents: 499, h_mo_per_unit: 1 });
      expect([result.status, result.payload.error?.code]).toEqual([400, "ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED"]);
      expect(db.commit).not.toHaveBeenCalled();
      expect([result.lines, result.totalHt]).toEqual([{ [ITEM_ID]: 550, [OTHER_ID]: 550 }, 1100]);
    });

    it("answers the committed line when the commit outcome is lost in transport", async () => {
      tiered();
      commitApplies();
      const applied = db.commit.getMockImplementation()!;
      let receipt: unknown = null;
      db.commit.mockImplementation(async (input) => {
        receipt = ((await applied(input)) as { data: unknown }).data;
        throw new Error("Connection reset");
      });
      const rpc = db.rpc.getMockImplementation()!;
      db.rpc.mockImplementation((name, input, options) =>
        name === "get_estimate_batch_receipt" ? Promise.resolve({ data: receipt, error: null }) : rpc(name, input, options));
      // A price suggestion keeps its applied state only if the line really carries the price.
      const result = await patchItems({ id: OTHER_ID, unit_price_ht_cents: 499 });
      expect(result.status, JSON.stringify(result.payload)).toBe(200);
      expect(result.payload.data?.item).toMatchObject({ unit_price_ht_cents: 499, line_total_ht_cents: 649 });
      expect([result.storedLinesSum, result.totalHt]).toEqual([1299, 1299]);
    });

    it("converts a line into a section in the batch commit that re-prices the remaining line and the footer", async () => {
      tiered();
      Object.assign(db.version, { max_section_depth: 2 });
      commitApplies();
      const result = await patchItems({ id: OTHER_ID, item_type: "section" });
      expect(result.status, JSON.stringify(result.payload)).toBe(200);
      expect(result.payload.data).toMatchObject({ converted_from_item_type: "line",
        item: { id: OTHER_ID, item_type: "section" }, version: { updated_at: COMMITTED_AT } });
      // One transaction carries the conversion, the remaining line back at 1.3 (500 < 1 000) and the footer.
      expect(db.commit).toHaveBeenCalledTimes(1);
      expect(result.lines).toEqual({ [ITEM_ID]: 650 });
      expect([result.storedLinesSum, result.totalHt]).toEqual([650, 650]);
      expect(db.forbiddenWrite).not.toHaveBeenCalled();
    });

    it("answers a conversion the transaction refuses with its own status, with nothing written", async () => {
      tiered();
      Object.assign(db.version, { max_section_depth: 2 });
      // The SQL writer refuses it (a child added to the section meanwhile, a depth it counts otherwise): nothing is written.
      db.commit.mockResolvedValue({ data: {
        committed: false, version: { id: VERSION_ID, updated_at: UPDATED_AT },
        results: [{ index: 0, op: "update", status: "error", code: "ESTIMATE_BATCH_INVALID_INPUT", message: "Le lot a été annulé." }],
      }, error: null });
      const result = await patchItems({ id: OTHER_ID, item_type: "section" });
      // The sentence of the code, not the one the transaction gives every refusal.
      expect([result.status, result.payload.error?.code, result.payload.error?.message])
        .toEqual([400, "ESTIMATE_BATCH_INVALID_INPUT", "Cette modification n’a pas pu être enregistrée. Rien n’a été écrit."]);
      expect(db.forbiddenWrite).not.toHaveBeenCalled();
      expect([result.lines, result.totalHt]).toEqual([{ [ITEM_ID]: 550, [OTHER_ID]: 550 }, 1100]);
    });

    it("leaves the draft unchanged when the batch commit of a conversion is refused", async () => {
      tiered();
      Object.assign(db.version, { max_section_depth: 2 });
      const before = structuredClone({ items: db.rows.estimate_items, version: db.version });
      db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
      const result = await patchItems({ id: OTHER_ID, item_type: "section" });
      expect([result.status, result.payload.error?.code]).toEqual([409, "ESTIMATE_BATCH_STALE"]);
      // Nothing was written apart from the one refused transaction: the item is still a priced line at 1.1.
      expect(db.forbiddenWrite).not.toHaveBeenCalled();
      expect(db.rows.estimate_items.find((item) => item.id === OTHER_ID)).toMatchObject({ item_type: "line", line_total_ht_cents: 550 });
      expect([result.lines, result.totalHt]).toEqual([{ [ITEM_ID]: 550, [OTHER_ID]: 550 }, before.version.total_ht_cents]);
    });

    it("previews a line converted into a section as a line that leaves the draft", async () => {
      tiered();
      Object.assign(db.version, { max_section_depth: 2 });
      const result = await executeEstimateBatch(VERSION_ID, [{ op: "update", id: OTHER_ID, data: { item_type: "section" } }],
        { ...OPTIONS, dryRun: true });
      expect(result.committed).toBe(false);
      const preview = (result as { preview: EstimateBatchPreview }).preview;
      // The converted line has no amount after the batch; the remaining line, back at 1.3 (500 < 1 000), is a tier effect
      // the preview counts in the total only, as for any edit.
      expect(preview.lines).toEqual([
        { item_id: OTHER_ID, before: expect.objectContaining({ line_total_ht_cents: 550 }), after: null },
      ]);
      expect(preview.total_ht_cents).toEqual({ before: 1100, after: 650 });
      expect(db.commit).not.toHaveBeenCalled();
    });

    it("previews an empty section converted into a line with no amount before it", async () => {
      tiered();
      const EMPTY_ID = "abababab-abab-4bab-8bab-abababababab";
      Object.assign(db.version, { max_section_depth: 2 });
      db.rows.estimate_items.push({ ...section(), id: EMPTY_ID, parent_id: SECTION_ID, position: 3, title: "Sous-section" });
      const result = await executeEstimateBatch(VERSION_ID,
        [{ op: "update", id: EMPTY_ID, data: { item_type: "line", unit_price_ht_cents: 300 } }], { ...OPTIONS, dryRun: true });
      expect(result.committed).toBe(false);
      const preview = (result as { preview: EstimateBatchPreview }).preview;
      // 500 + 500 + 300 stays above the 1 000 threshold: the new line is priced at 1.1, the others keep their amounts.
      expect(preview.lines).toEqual([{ item_id: EMPTY_ID, before: { pu_ht_cents: null, line_total_ht_cents: null },
        after: expect.objectContaining({ pu_ht_cents: 330, line_total_ht_cents: 330 }) }]);
      expect(preview.total_ht_cents).toEqual({ before: 1100, after: 1430 });
      expect(db.commit).not.toHaveBeenCalled();
    });

    it("leaves out of the preview a section that is no line at the end of the batch", async () => {
      tiered();
      const EMPTY_ID = "abababab-abab-4bab-8bab-abababababab";
      Object.assign(db.version, { max_section_depth: 2 });
      db.rows.estimate_items.push({ ...section(), id: EMPTY_ID, parent_id: SECTION_ID, position: 3, title: "Sous-section" });
      const result = await executeEstimateBatch(VERSION_ID, [
        { op: "update", id: EMPTY_ID, data: { item_type: "line", unit_price_ht_cents: 300 } },
        { op: "update", id: EMPTY_ID, data: { item_type: "section" } },
      ], { ...OPTIONS, dryRun: true });
      const preview = (result as { preview: EstimateBatchPreview }).preview;
      expect(preview.lines).toEqual([]);
      expect(preview.total_ht_cents).toEqual({ before: 1100, after: 1100 });
    });

    it("refuses an engine 3 conversion inside a batch, before anything is written", async () => {
      tiered();
      Object.assign(db.version, { calc_engine_version: 3 });
      await expect(executeEstimateBatch(VERSION_ID, [{ op: "update", id: OTHER_ID, data: { item_type: "section" } }], OPTIONS))
        .resolves.toMatchObject({ committed: false, results: [{ status: "error", code: "ESTIMATE_V3_ITEM_CONVERSION_UNAVAILABLE" }] });
      expect(db.commit).not.toHaveBeenCalled();
    });

    it("keeps the direct write of PATCH /items under a fixed margin", async () => {
      tiered();
      Object.assign(db.version, { margin_mode: "fixed", margin_multiplier: 1.3 });
      allowDirectItemWrites();
      const result = await patchItems({ id: OTHER_ID, unit_price_ht_cents: 499 });
      expect(result.status, JSON.stringify(result.payload)).toBe(200);
      // Only the written line moves, at the fixed multiplier, as before.
      expect(result.payload.data?.item).toMatchObject({ unit_price_ht_cents: 499, line_total_ht_cents: 649 });
      expect(result.lines).toEqual({ [ITEM_ID]: 550, [OTHER_ID]: 649 });
      expect(db.commit).not.toHaveBeenCalled();
    });
  });

  // TI-534: the projection checked by the database (D12) carries the FO provision its trigger gives each v3 line.
  it("projects a v3 line with the FO provision of its supply type, on a supply type change and at creation", async () => {
    const TUBE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    Object.assign(db.version, {
      calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1, discount_amount_cents: null,
      gross_ht_cents: 1000, discount_applied_cents: 0, commercial_rounding_cents: 0,
    });
    db.rows.estimate_items = [section(), {
      ...line(), h_mo: 0, h_mo_per_unit: 0, unit_code: "u", pricing_status: "priced", fo_provision: 1, k_fo_manual: false,
    }];
    db.rows.estimate_fo_preferences = [];
    db.rows.supply_types = [{ id: TUBE_ID, tenant_id: TENANT_ID, code: "tube", name: "Tube", default_fo_provision: 1.13 }];
    db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    const operations: BatchOperationInput[] = [
      { op: "update", id: ITEM_ID, data: { supply_type_id: TUBE_ID } },
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "Coude", quantity: 2, unit_price_ht_cents: 500 } },
    ];
    await expect(executeEstimateBatch(VERSION_ID, operations, OPTIONS)).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
    const sent = db.commit.mock.calls[0][0] as {
      p_operations: unknown; p_created_ids: Array<{ id: string }>; p_item_updates: Array<Record<string, unknown>>;
      p_version_patch: Record<string, unknown>;
    };
    const createdId = sent.p_created_ids[0].id;
    // TI-534 current contract: one K FO, 1.13 for Tube and 1.02 without a family.
    expect(Object.fromEntries(sent.p_item_updates.map((update) => [update.id, [update.pu_ht_cents, update.line_total_ht_cents]])))
      .toEqual({ [ITEM_ID]: [1130, 1130], [createdId]: [510, 1020] });
    expect(sent.p_version_patch).toMatchObject({ gross_ht_cents: 2150, total_ht_cents: 2150 });
    // The provision is the database's: the operations replayed by an idempotent retry stay those of the client.
    expect(JSON.stringify(sent.p_operations)).not.toContain("fo_provision");
  });
  // TI-682, lot C: the internal reason of an exclusion is a line key of the batch, on create and update, written with
  // the status by anyone who may write the line. « Was not priced » is the database's: never an input.
  describe("status_reason", () => {
    const NOTE = "Fourni par le maître d'ouvrage";
    function asV3(status = "not_priced") {
      Object.assign(db.version, {
        calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1, discount_amount_cents: null,
        gross_ht_cents: 0, discount_applied_cents: 0, commercial_rounding_cents: 0, total_ht_cents: 0, total_tax_cents: 0,
        total_ttc_cents: 0,
      });
      db.rows.estimate_items = [section(), {
        ...line(), unit_price_ht_cents: 0, h_mo: 0, h_mo_per_unit: 0, unit_code: "u", pricing_status: status, fo_provision: 1,
        pu_ht_cents: null, line_total_ht_cents: 0, line_tax_cents: 0, line_total_ttc_cents: 0,
        was_not_priced: status === "not_priced", status_reason: null,
      }];
      db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    }
    const sentOperations = () => (db.commit.mock.calls[0][0] as { p_operations: unknown }).p_operations;

    it("sends the reason with the status, its note trimmed, on update and on create", async () => {
      asV3();
      const operations: BatchOperationInput[] = [
        { op: "update", id: ITEM_ID, data: { pricing_status: "out_of_scope", status_reason: { code: "client_supplied", note: `  ${NOTE}\n` } } },
        { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "Hors lot direct", pricing_status: "out_of_scope",
          status_reason: { code: "other_trade" } as never } },
      ];
      await expect(executeEstimateBatch(VERSION_ID, operations, OPTIONS)).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
      expect(sentOperations()).toEqual([
        { op: "update", id: ITEM_ID, data: { pricing_status: "out_of_scope", status_reason: { code: "client_supplied", note: NOTE } } },
        { op: "create", data: expect.objectContaining({ pricing_status: "out_of_scope", status_reason: { code: "other_trade", note: null } }) },
      ]);
    });

    it("clears the reason with null", async () => {
      asV3("out_of_scope");
      await expect(executeEstimateBatch(VERSION_ID, [{ op: "update", id: ITEM_ID, data: { status_reason: null } }], OPTIONS))
        .rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
      expect(sentOperations()).toEqual([{ op: "update", id: ITEM_ID, data: { status_reason: null } }]);
    });

    it.each([
      ["an unknown code", { status_reason: { code: "unknown" } }],
      ["a note of 9 characters", { status_reason: { code: "other_trade", note: "123456789" } }],
      ["« other » without a note", { status_reason: { code: "other", note: "  " } }],
      ["« was not priced » as an input", { was_not_priced: false }],
    ])("refuses %s before anything is written", async (_name, data) => {
      asV3();
      await expect(executeEstimateBatch(VERSION_ID, [{ op: "update", id: ITEM_ID, data } as never], OPTIONS)).rejects.toThrow();
      expect(db.commit).not.toHaveBeenCalled();
    });

    // TI-682, lot C, PR 4: the written reserve is declared by an administrator through its own route, never by the batch.
    it.each([
      ["update", { op: "update", id: ITEM_ID, data: { offer_choice: { kind: "reserve", basis: "private_estimate", code: "pending_survey" } } }],
      ["update to null", { op: "update", id: ITEM_ID, data: { offer_choice: null } }],
      ["create", { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "Ligne", pricing_status: "not_priced",
        offer_choice: { kind: "reserve", basis: "private_estimate", code: "pending_survey" } } }],
    ])("refuses the written reserve as a batch input (%s), by name, before anything is written", async (_name, operation) => {
      asV3();
      await expect(executeEstimateBatch(VERSION_ID, [operation as never], OPTIONS)).rejects.toThrow(/réserve écrite/);
      expect(db.commit).not.toHaveBeenCalled();
    });

    it("can price a reserved line before deleting it in the same v3 batch", async () => {
      asV3();
      db.rows.estimate_items[1].offer_choice = { kind: "reserve", basis: "private_estimate", code: "pending_survey",
        note: null, decided_by: ACTOR_ID, decided_at: UPDATED_AT };
      const operations: BatchOperationInput[] = [
        { op: "update", id: ITEM_ID, data: { pricing_status: "priced", unit_price_ht_cents: 500 } },
        { op: "delete", id: ITEM_ID },
      ];
      await expect(executeEstimateBatch(VERSION_ID, operations, { ...OPTIONS, dryRun: true })).resolves.toMatchObject({
        committed: false, results: [{ op: "update", status: "ok", data: { dry_run: true } },
          { op: "delete", status: "ok", data: { dry_run: true } }],
      });
      expect(db.commit).not.toHaveBeenCalled();
      await expect(executeEstimateBatch(VERSION_ID, operations, OPTIONS)).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
      expect(sentOperations()).toEqual(operations);
    });

    it("refuses « was not priced » at creation too", async () => {
      asV3();
      await expect(executeEstimateBatch(VERSION_ID, [{ op: "create", data: {
        item_type: "line", parent_id: SECTION_ID, title: "Ligne", pricing_status: "out_of_scope", was_not_priced: true,
      } } as never], OPTIONS)).rejects.toThrow();
      expect(db.commit).not.toHaveBeenCalled();
    });

    it("refuses a reason on an engine 1 line by name", async () => {
      await expect(executeEstimateBatch(VERSION_ID, [
        { op: "update", id: ITEM_ID, data: { status_reason: { code: "other_trade", note: null } } },
      ], OPTIONS)).resolves.toMatchObject({
        committed: false, results: [expect.objectContaining({ status: "error", code: "ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED" })],
      });
      expect(db.commit).not.toHaveBeenCalled();
    });

    it("refuses by name a new reason on a line that is not excluded", async () => {
      asV3("out_of_scope");
      await expect(executeEstimateBatch(VERSION_ID, [
        { op: "update", id: ITEM_ID, data: { pricing_status: "priced", status_reason: { code: "other_trade", note: null } } },
      ], OPTIONS)).resolves.toMatchObject({
        committed: false, results: [expect.objectContaining({ status: "error", code: "ESTIMATE_STATUS_REASON_STATUS_MISMATCH" })],
      });
      expect(db.commit).not.toHaveBeenCalled();
    });
  });

  // TI-541, réponse de Maxime du 11/11/2026 : une POSE SEULE ne prend ni pertes ni transport. La projection contrôlée
  // par la base (D12) porte donc une provision de 1 sur une ligne qui devient POSE SEULE ou qui est créée ainsi, et
  // reprend celle du type quand la ligne quitte cette nature.
  it("projects automatic POSE SEULE K FO as one, restoring the configured family coefficient when it leaves", async () => {
    const TUBE_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const POSE_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    Object.assign(db.version, {
      calc_engine_version: 3, sale_coefficient_fo: 1, sale_coefficient_mo: 1, discount_amount_cents: null,
      gross_ht_cents: 2030, discount_applied_cents: 0, commercial_rounding_cents: 0,
    });
    const v3Line = { h_mo: 0, h_mo_per_unit: 0, unit_code: "u", pricing_status: "priced", supply_type_id: TUBE_ID, k_fo_manual: false };
    db.rows.estimate_items = [section(),
      { ...line(), ...v3Line, k_fo: 1.03, fo_provision: 1, line_nature: "supply_only" },
      { ...line(), ...v3Line, id: POSE_ID, position: 2, fo_provision: 1, line_nature: "pose_only" }];
    db.rows.supply_types = [{ id: TUBE_ID, tenant_id: TENANT_ID, code: "tube", name: "Tube", default_fo_provision: 1.03 }];
    db.commit.mockResolvedValue({ data: null, error: { code: "40001", message: "ESTIMATE_BATCH_STALE" } });
    const operations: BatchOperationInput[] = [
      { op: "update", id: ITEM_ID, data: { line_nature: "pose_only" } },
      { op: "update", id: POSE_ID, data: { line_nature: "supply_only" } },
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "Supportage", quantity: 2, unit_price_ht_cents: 500,
        line_nature: "pose_only" } },
    ];
    await expect(executeEstimateBatch(VERSION_ID, operations, OPTIONS)).rejects.toMatchObject({ code: "ESTIMATE_BATCH_STALE" });
    const sent = db.commit.mock.calls[0][0] as { p_created_ids: Array<{ id: string }>; p_item_updates: Array<Record<string, unknown>> };
    // Devenue POSE SEULE : 1 × 1 000 × 1 = 1 000. Redevenue fourniture, tube : 1 000 × 1,030 = 1 030.
    // Créée POSE SEULE : 2 × (500 × 1) = 1 000, sans le 1,010 d'une ligne neuve.
    expect(Object.fromEntries(sent.p_item_updates.map((update) => [update.id, [update.pu_ht_cents, update.line_total_ht_cents]])))
      .toEqual({ [ITEM_ID]: [1000, 1000], [POSE_ID]: [1030, 1030], [sent.p_created_ids[0].id]: [500, 1000] });
  });

  it("bulk-verifies FK references in one query per table, accepts uppercase UUIDs, and skips redundant estimate_versions re-reads", async () => {
    const PROD_1 = "10000000-0000-4000-8000-0000000000ab";
    const PROD_2 = "10000000-0000-4000-8000-0000000000cd";
    const PROD_3 = "10000000-0000-4000-8000-0000000000ef";
    const PROD_MISSING = "10000000-0000-4000-8000-000000000099";
    db.rows.products = [
      { id: PROD_1, tenant_id: TENANT_ID },
      { id: PROD_2, tenant_id: TENANT_ID },
      { id: PROD_3, tenant_id: TENANT_ID },
    ];
    const validOps: BatchOperationInput[] = [
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "L1", product_id: PROD_1.toUpperCase() } },
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "L2", product_id: PROD_2 } },
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "L3", product_id: PROD_3.toUpperCase() } },
    ];
    const preview = await executeEstimateBatch(VERSION_ID, validOps, { ...OPTIONS, dryRun: true });
    expect(preview.results.every((entry) => entry.status === "ok")).toBe(true);
    const productReads = db.from.mock.calls.filter(([table]) => table === "products");
    const versionReads = db.from.mock.calls.filter(([table]) => table === "estimate_versions");
    // All 3 distinct product_ids are checked in a single bulk `.in(...)` query instead of 3 `.maybeSingle()` calls.
    expect(productReads).toHaveLength(1);
    // Version is read once for access and once for assertBatchVersionUnchanged (no extra prepareEstimateBatch re-read).
    expect(versionReads).toHaveLength(2);

    const invalidResult = await executeEstimateBatch(VERSION_ID, [
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "OK", product_id: PROD_1 } },
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "Bad", product_id: PROD_MISSING } },
    ], OPTIONS);
    expect(invalidResult).toMatchObject({
      committed: false,
      results: [
        { index: 0, op: "create", status: "ok", data: { rolled_back: true } },
        { index: 1, op: "create", status: "error", code: "BAD_REQUEST", message: "product_id invalide." },
      ],
    });
  });

  it("maintains incremental position and sibling indexes across create, move, delete and reorder", async () => {
    db.rows.estimate_items.push(line(CHILD_ID, 2));
    const moved = await executeEstimateBatch(VERSION_ID, [
      { op: "delete", id: ITEM_ID },
      { op: "update", id: CHILD_ID, data: { position: 1 } },
      { op: "create", data: { item_type: "line", parent_id: SECTION_ID, title: "Apres suppression" } },
      { op: "reorder", data: { parent_id: SECTION_ID, ordered_ids: [CHILD_ID] } },
    ], { ...OPTIONS, dryRun: true });
    // Reorder omits the newly created item (which landed at position 2), so conflict is detected at index 3.
    expect(moved).toMatchObject({
      committed: false,
      results: [
        { index: 0, op: "delete", status: "ok", data: { rolled_back: true } },
        { index: 1, op: "update", status: "ok", data: { rolled_back: true } },
        { index: 2, op: "create", status: "ok", data: { rolled_back: true } },
        { index: 3, op: "reorder", status: "error", code: "CONFLICT" },
      ],
    });

    const collision = await executeEstimateBatch(VERSION_ID, [
      { op: "update", id: CHILD_ID, data: { position: 1 } },
    ], OPTIONS);
    expect(collision).toMatchObject({
      committed: false,
      results: [{ index: 0, op: "update", status: "error", code: "CONFLICT" }],
    });
  });
});
