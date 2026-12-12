import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/estimates/server-context", async (original) => ({
  ...await original<typeof import("@/lib/estimates/server-context")>(),
  getAuthenticatedContext: vi.fn(),
}));
vi.mock("@/lib/estimates/read-all-items-server", () => ({
  readAllEstimateItems: vi.fn(),
  assertEstimateVersionUnchanged: vi.fn(),
}));
vi.mock("@/lib/feature-flags", () => ({ isFeatureEnabled: vi.fn() }));
vi.mock("@/lib/estimates/ai-draft-availability", () => ({ isEstimateAiDraftEnabled: () => false }));
vi.mock("@/lib/estimates/structure-drafts", () => ({
  readAiStructureApplicationsForVersion: vi.fn(async () => []),
  enrichEstimateItemsWithAiStructureProvenance: vi.fn(async (input: { items: unknown[] }) => input.items),
}));
vi.mock("@/lib/estimates/generated-ouvrage-provenance", () => ({
  readGeneratedOuvrageApplicationsForVersion: vi.fn(async () => []),
  enrichEstimateItemsWithGeneratedOuvrageProvenance: vi.fn(async (input: { items: unknown[] }) => input.items),
}));
vi.mock("@/lib/estimates/version-zero-drafts", () => ({
  fetchVersionZeroDraftSummary: vi.fn(async () => null),
  enrichEstimateItemsWithVersionZeroProvenance: vi.fn(async (input: { items: unknown[] }) => input.items),
}));

import { isFeatureEnabled } from "@/lib/feature-flags";
import { selectedFoPriceOrigin } from "./fo-price-origin";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { enrichEstimateItemsWithAiStructureProvenance } from "@/lib/estimates/structure-drafts";
import { enrichEstimateItemsWithGeneratedOuvrageProvenance } from "@/lib/estimates/generated-ouvrage-provenance";
import { enrichEstimateItemsWithVersionZeroProvenance } from "@/lib/estimates/version-zero-drafts";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { conflict, internalError } from "@/lib/http/api-response";
import {
  SENT_ENGINE_1_LINE,
  SENT_ENGINE_1_VERSION,
  RETIRED_ESTIMATE_VERSION,
  SENT_ESTIMATE_IDS,
  SENT_ESTIMATE_PROJECT,
  TODAY_LABOR_ROLE,
} from "@/test/fixtures/sent-estimate";

const TODAY_MARGIN_TIER = { id: "a1000000-0000-4000-8000-000000000007", tenant_id: SENT_ESTIMATE_IDS.tenant,
  threshold_cents: 0, multiplier: 1.5, position: 1, created_at: SENT_ENGINE_1_VERSION.created_at,
  updated_at: SENT_ENGINE_1_VERSION.updated_at };

// The database as the tenant has it today: the role costs more than when the estimate was sent.
function createSupabase(version: object, status: string, proofs: object = {}, products: object[] = []) {
  const tables: Record<string, unknown[]> = {
    estimate_versions: [{ ...version, status, estimate_projects: SENT_ESTIMATE_PROJECT }],
    estimate_categories: [],
    estimate_fo_preferences: [],
    supply_types: [],
    labor_roles: [TODAY_LABOR_ROLE],
    estimate_suggestion_rules: [],
    margin_tiers: [TODAY_MARGIN_TIER],
    products,
  };
  const read: string[] = [];
  const filters: [table: string, column: string, value: unknown][] = [];
  const supabase = {
    rpc(name: string) {
      if (name !== "read_takeoff_vertical_line_sources") throw new Error("Unexpected RPC: "+name);
      return Promise.resolve({data:proofs,error:null});
    },
    from(table: string) {
      if (!(table in tables)) throw new Error(`Unexpected table: ${table}`);
      read.push(table);
      const result = { data: tables[table], error: null };
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => { filters.push([table, column, value]); return builder; },
        in: (column: string, value: unknown) => { filters.push([table, column, value]); return builder; },
        order: () => builder,
        single: async () => ({ data: tables[table][0], error: null }),
        then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
      };
      return builder;
    },
  };
  return { supabase, read, filters };
}

// The export context feeds the costing sheets (BDC, DPGF): today's roles, tiers and labour flag are
// what they calculate a version with, so a version they read frozen gets none.
describe("getEstimateVersionDetails export calculation context", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isFeatureEnabled).mockResolvedValue(true);
  });

  const readDetails = async (version: object, line: object, status: string, proofs:object = {}, includeItems?: "legacy") => {
    const { supabase, read } = createSupabase(version, status, proofs);
    vi.mocked(readAllEstimateItems).mockResolvedValue((Array.isArray(line) ? line : [line]) as never);
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: supabase as never,
      userId: SENT_ESTIMATE_IDS.user,
      tenantId: SENT_ESTIMATE_IDS.tenant,
      tenantRole: "engineer",
    });
    const details = await getEstimateVersionDetails(SENT_ESTIMATE_IDS.version, { includeExportCalculationContext: true, includeItems });
    return { details, read };
  };

  it("retrouve en une lecture les seules références validées retenues sans transmettre les identifiants de validation", async () => {
    const product = { id: "00000000-0000-4000-8000-000000000033", unit: "m", unit_price_cents: 1250,
      reference_price_validation_id: "interne", reference_quantity: 800, catalogue_status: "validated" };
    const version = { ...SENT_ENGINE_1_VERSION, calc_engine_version: 3 };
    const item = { ...SENT_ENGINE_1_LINE, product_id: product.id, quantity: 30, unit_code: "ml", unit_price_ht_cents: 1250,
      fo_price_origin: selectedFoPriceOrigin({ product_id: product.id, price_source: "reference" }) };
    const rows = [item, { ...item, id: "00000000-0000-4000-8000-000000000031", unit_price_ht_cents: 1200 },
      { ...item, id: "00000000-0000-4000-8000-000000000032", fo_price_origin: null }];
    const { supabase, read, filters } = createSupabase(version, "draft", {}, [product]);
    vi.mocked(readAllEstimateItems).mockResolvedValue(rows as never);
    vi.mocked(getAuthenticatedContext).mockResolvedValue({
      supabase: supabase as never, userId: SENT_ESTIMATE_IDS.user, tenantId: SENT_ESTIMATE_IDS.tenant, tenantRole: "engineer",
    });
    const { items } = await getEstimateVersionDetails(SENT_ESTIMATE_IDS.version);
    expect(read.filter(table => table === "products")).toHaveLength(1);
    expect(filters.filter(([table]) => table === "products")).toEqual([
      ["products", "tenant_id", SENT_ESTIMATE_IDS.tenant], ["products", "is_active", true],
      ["products", "catalogue_status", "validated"], ["products", "id", [product.id]],
    ]);
    expect(items[0]?.selected_reference_price).toEqual({ product_id: product.id, unit: "m", unit_price_cents: 1250, reference_quantity: 800 });
    expect(items.slice(1).every(row => !row.selected_reference_price)).toBe(true);
    expect((await readDetails(version, rows, "draft")).read).not.toContain("products");
  });

  it("reads legacy workbook lines once and lets the V3 document read its own lines", async () => {
    const legacy = await readDetails(SENT_ENGINE_1_VERSION, SENT_ENGINE_1_LINE, "sent", {}, "legacy");
    expect(readAllEstimateItems).toHaveBeenCalledTimes(1);
    expect(legacy.details.items.map((item) => item.id)).toEqual([SENT_ENGINE_1_LINE.id]);
    vi.clearAllMocks();
    const version3 = { ...SENT_ENGINE_1_VERSION, calc_engine_version: 3 };
    const current = await readDetails(version3, SENT_ENGINE_1_LINE, "draft", {}, "legacy");
    expect(current.details.items).toEqual([]);
    expect(readAllEstimateItems).not.toHaveBeenCalled();
    expect(assertEstimateVersionUnchanged).toHaveBeenCalledOnce();
  });

  it("uses this version’s journal for lines without a job and drops a persisted proof after withdrawal",async () => {
    const item = {...SENT_ENGINE_1_LINE,source_job_id:null,source_metadata:{takeoff_vertical_proof:{revision:0},reference:"A"}};
    const id = "aa111111-1111-4111-8111-111111111111";
    const proof = {project_id:id,item_id:id,version_id:id,receipt_id:id,quantity:26,unit:"m",plans:[],vertical:{
      id,revision:1,active:true,quantity:25.3,unit:"m",scope_kind:"all",shaft_number:null,shaft_label:null,measure:"length",
      lines:[],verticals_count:1,left_out_count:0}};
    const journal = await readDetails(SENT_ENGINE_1_VERSION,{...item,id},"draft",{[id]:proof});
    expect(journal.details.items[0].source_metadata).toMatchObject({reference:"A",takeoff_vertical_proof:proof});
    const ordinary = { ...SENT_ENGINE_1_LINE, id: "aa222222-2222-4222-8222-222222222222" };
    const horsLot = { ...item, id, source_provider: "dpgf", pricing_status: "out_of_scope", unit_code: null };
    const plans = [{ job_id: id, kind: "historique", quantity: 5, unit: null }];
    const loaded = await readDetails({ ...SENT_ENGINE_1_VERSION, calc_engine_version: 3 }, [horsLot, ordinary], "draft",
      { [id]: { ...proof, quantity: 31, unit: null, plans } });
    expect(loaded.details.items.map(row => row.id)).toEqual([id, ordinary.id]);
    expect(loaded.details.items[0].source_metadata).toMatchObject({ takeoff_vertical_proof: { quantity: 31, unit: null, plans, vertical: { unit: "m" } } });
    const withdrawn = await readDetails(SENT_ENGINE_1_VERSION,{...item,id},"draft");
    expect(withdrawn.details.items[0].source_metadata).toEqual({reference:"A"});
  });

  it("gives a draft engine-1 version today's rates, tiers and labour flag to calculate with", async () => {
    const { details } = await readDetails(SENT_ENGINE_1_VERSION, SENT_ENGINE_1_LINE, "draft");
    expect(details.labor_roles).toEqual([TODAY_LABOR_ROLE]);
    expect(details.margin_tiers).toEqual([TODAY_MARGIN_TIER]);
    expect(details.is_labor_split_enabled).toBe(true);
  });

  it("does not read the lines or costing context of a retired estimate", async () => {
    await expect(readDetails(RETIRED_ESTIMATE_VERSION, SENT_ENGINE_1_LINE, "sent")).rejects.toMatchObject({ status: 404 });
    expect(readAllEstimateItems).not.toHaveBeenCalled();
    expect(isFeatureEnabled).not.toHaveBeenCalled();
  });

  // Named exception (resolveEstimateCostingSheetSource): the costing sheets of an engine-1 version are
  // built from its inputs, so its context keeps today's roles.
  it("keeps today's roles in the context of a sent engine-1 version", async () => {
    const { details } = await readDetails(SENT_ENGINE_1_VERSION, SENT_ENGINE_1_LINE, "sent");
    expect(details.labor_roles).toEqual([TODAY_LABOR_ROLE]);
    expect(details.is_labor_split_enabled).toBe(true);
  });

  it("runs provenance enrichers concurrently and merges multi-layer metadata overlays", async () => {
    let active = 0;
    let peak = 0;
    const defer = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    vi.mocked(enrichEstimateItemsWithAiStructureProvenance).mockImplementationOnce(async ({ items }) => {
      active += 1;
      peak = Math.max(peak, active);
      await defer();
      active -= 1;
      return items.map((item) => ({ ...item, source_metadata: { ai_structure: { draft_id: "d1" } } })) as never;
    });
    vi.mocked(enrichEstimateItemsWithGeneratedOuvrageProvenance).mockImplementationOnce(async ({ items }) => {
      active += 1;
      peak = Math.max(peak, active);
      await defer();
      active -= 1;
      return items.map((item) => ({ ...item, source_metadata: { generated_ouvrage: { candidate_id: "c1" } } })) as never;
    });
    vi.mocked(enrichEstimateItemsWithVersionZeroProvenance).mockImplementationOnce(async ({ items }) => {
      active += 1;
      peak = Math.max(peak, active);
      await defer();
      active -= 1;
      return items.map((item) => ({ ...item, source_metadata: { version_zero: { line_id: "l1" } } })) as never;
    });

    const { details } = await readDetails(SENT_ENGINE_1_VERSION, SENT_ENGINE_1_LINE, "draft");
    expect(peak).toBe(3);
    expect(details.items[0].source_metadata).toMatchObject({
      ai_structure: { draft_id: "d1" },
      generated_ouvrage: { candidate_id: "c1" },
      version_zero: { line_id: "l1" },
    });
  });
});

// A version of more than one page of items (500): a write that adds or removes a line between two pages fails the
// item read itself, before the check that ends the whole read.
describe("getEstimateVersionDetails when a write crosses the pages of its items", () => {
  const incoherent = internalError("Impossible de vérifier la lecture complète des lignes.");
  let versionFilters: [table: string, column: string, value: unknown][] = [];
  const readCrossed = async () => {
    const { supabase, filters } = createSupabase(SENT_ENGINE_1_VERSION, "draft");
    versionFilters = filters;
    vi.mocked(isFeatureEnabled).mockResolvedValue(true);
    vi.mocked(readAllEstimateItems).mockRejectedValue(incoherent);
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ supabase: supabase as never, userId: SENT_ESTIMATE_IDS.user,
      tenantId: SENT_ESTIMATE_IDS.tenant, tenantRole: "engineer" });
    return getEstimateVersionDetails(SENT_ESTIMATE_IDS.version, { includeEditorTaxRates: true });
  };
  // The fake database answers its one version to any read: the read must have asked for this one, in the reader's tenant.
  const expectVersionAskedFor = () => expect(versionFilters.filter(([table]) => table === "estimate_versions")
    .map(([, column, value]) => [column, value])).toEqual([["id", SENT_ESTIMATE_IDS.version], ["tenant_id", SENT_ESTIMATE_IDS.tenant]]);
  beforeEach(() => vi.clearAllMocks());

  it("answers that the version changed, which its reader meets by reading again", async () => {
    vi.mocked(assertEstimateVersionUnchanged).mockRejectedValue(conflict("Version modifiée ailleurs.", undefined, "VERSION_CONFLICT"));
    await expect(readCrossed()).rejects.toMatchObject({ status: 409, code: "VERSION_CONFLICT" });
    expectVersionAskedFor();
  });

  it("keeps the failure of a read that no write explains", async () => {
    vi.mocked(assertEstimateVersionUnchanged).mockResolvedValue(undefined);
    await expect(readCrossed()).rejects.toBe(incoherent);
    expectVersionAskedFor();
    // One check, of the version this read took before its items.
    expect(vi.mocked(assertEstimateVersionUnchanged).mock.calls.map(([input]) => [input.version.id, input.version.updated_at]))
      .toEqual([[SENT_ENGINE_1_VERSION.id, SENT_ENGINE_1_VERSION.updated_at]]);
  });
});
