import { beforeEach, describe, expect, it, vi } from "vitest";

// « Proposer les prix » (TI-808), parcours serveur sur des données fictives : la recherche du catalogue, les conditions
// d'offre, la liste des devis émis et l'écrivain de lot sont remplacés ; le rapprochement, le plan et le calcul de ligne
// du moteur 3 sont les vrais. Q 12 u, offre 2,45 € × K FO 1 × c_FO 1,30 = PU 3,19 € (318,5 arrondi au centime) : la
// simulation de l'écrivain le renvoie, sauf quand un test lui fait écrire un autre PU (K FO automatique) ou refuser.

type SourceVersion = { id: string; engine?: number; currency?: string; error?: { status: 404 | 500 }; items?: unknown[] };

const mocks = vi.hoisted(() => ({
  executeEstimateBatch: vi.fn(),
  receipt: vi.fn(),
  suggest: vi.fn(),
  items: [] as unknown[],
  status: "draft",
  updatedAt: "2026-12-09T08:00:00Z",
  role: "engineer",
  lockHeld: true,
  sources: [] as SourceVersion[],
  writerPu: 319,
  writerRefuses: false,
}));

vi.mock("@/lib/estimates/batch", () => ({ executeEstimateBatch: mocks.executeEstimateBatch, getEstimateBatchReceipt: mocks.receipt }));
vi.mock("@/lib/estimates/supplier-comparison-server", () => ({ suggestEstimateCataloguePrices: mocks.suggest }));
vi.mock("@/lib/estimates/supplier-offer-conditions", () => ({
  readSupplierOfferConditions: vi.fn(async (_supabase: unknown, _tenant: string, ids: string[]) =>
    new Map(ids.map((id) => [id, { unit: "u", is_active: true, unit_price_cents: 245 }]))),
}));
vi.mock("@/lib/estimates/version-totals", () => ({
  resolveEstimateV3LineContext: vi.fn(async () => ({ laborRatesById: new Map(), laborSplitEnabled: false })),
}));
vi.mock("@/lib/estimates/section-copy-read-server", () => ({
  listEstimateImportSources: vi.fn(async () => ({ items: mocks.sources.map((source, index) => ({
    id: source.id, status: "accepted", project_name: `Affaire fictive ${index + 1}`, version_number: 1,
  })) })),
  readAllItemsForCopy: vi.fn(async (_supabase: unknown, _tenant: string, version: { id: string }) =>
    mocks.sources.find((source) => source.id === version.id)?.items ?? mocks.items),
}));
vi.mock("@/lib/estimates/server-context", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/estimates/server-context")>();
  const rows = { data: [], error: null };
  const query = {
    select: () => query, eq: () => query, in: () => query,
    then: (resolve: (value: typeof rows) => unknown) => resolve(rows),
  };
  const { ApiError } = await import("@/lib/http/api-response");
  return {
    assertDraftStatus: original.assertDraftStatus,
    assertDraftLockOwnedByCurrentUser: vi.fn(async () => {
      if (!mocks.lockHeld) throw new ApiError({ status: 409, code: "LOCK_REQUIRED", message: "Verrou requis." });
      return { session_id: "50000000-0000-4000-8000-000000000001" };
    }),
    getAuthenticatedContext: vi.fn(async () => ({ supabase: { from: () => query }, tenantId: "tenant", userId: "owner",
      tenantRole: mocks.role })),
    getEditorVersionAccessOrThrow: vi.fn(async (_supabase: unknown, id: string) => {
      const source = mocks.sources.find((entry) => entry.id === id)!;
      if (source.error) throw new ApiError({ status: source.error.status, code: "SOURCE_READ", message: "Lecture impossible." });
      return {
        version: { id, updated_at: "2026-10-01T08:00:00Z", status: "accepted", calc_engine_version: source.engine ?? 3,
          currency: source.currency ?? "EUR", sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2 },
        project: { id: `project-${id}`, user_id: "owner", name: "Affaire fictive" },
      };
    }),
    getVersionAccessOrThrow: vi.fn(async (_supabase: unknown, id: string) => ({
      version: { id, updated_at: mocks.updatedAt, status: mocks.status, calc_engine_version: 3, tax_rate_bp: 2000,
        sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2, total_ht_cents: 100000, currency: "EUR", rounding_mode: "none",
        rounding_step_cents: 1, discount_bp: 0, discount_amount_cents: null },
      project: { id: "project", user_id: "owner", name: "Affaire fictive" },
    })),
  };
});

import { applyPriceProposals, previewPriceProposals } from "@/lib/estimates/price-proposal-server";

const VERSION = "10000000-0000-4000-8000-000000000001";
const LINE = "10000000-0000-4000-8000-000000000011";
const PRICED = "10000000-0000-4000-8000-000000000012";
const METRES = "10000000-0000-4000-8000-000000000013";
const PRODUCT = "20000000-0000-4000-8000-000000000001";
const OFFER = "30000000-0000-4000-8000-000000000001";
const TOKEN = "2026-12-09T08:00:00Z";

const line = (id: string, extra: Record<string, unknown> = {}) => ({
  id, version_id: VERSION, item_type: "line", parent_id: null, position: 1, title: "Coude cuivre à souder 90° DN 20",
  unit_code: "u", quantity: 12, pricing_status: "priced", line_nature: null, unit_price_ht_cents: 0, supply_type_id: null,
  k_fo: 1, fo_provision: 1, h_mo_per_unit: null, h_mo_atelier_per_unit: null, h_mo_chantier_per_unit: null,
  h_mo_majoration: 1, k_mo: 1, k_mo_atelier: null, k_mo_chantier: null, labor_role_id: null, labor_role_atelier_id: null,
  labor_role_chantier_id: null, selected_supplier_price_id: null, fo_price_origin: null, imposed_pu_ht_cents: null,
  pu_ht_cents: 0, tax_rate_bp: 2000, ...extra,
});

const suggestion = {
  price_source: "supplier", supplier_price_id: OFFER, product_id: PRODUCT, product_designation: "Coude cuivre à souder 90° DN 20",
  product_reference: "ART-001", product_type: null, product_catalogue_status: "validated", supplier_id: "s1",
  supplier_name: "Négoce Fictif", supplier_reference: "NF-20", unit: "u", unit_price_cents: 245, adjusted_unit_price_cents: 245,
  currency: "EUR", updated_at: "2026-11-30T08:00:00Z", is_stale: false, stale_days: 180, relevance_score: 6000,
  has_material_index_adjustment: false, material_index_code: null, material_index_value: null, catalogue_url: null,
  transport_mode: null, supplier_offer_count: 1, alternatives: [],
};

const selection = { line_id: LINE, proposal_id: `offer:${OFFER}`, expected_supply_cost_cents: 245, expected_pu_ht_cents: 319 };
const CLIENT_KEY = "40000000-0000-4000-8000-000000000001";
const OTHER_OFFER = "30000000-0000-4000-8000-000000000002";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const apply = (extra: Record<string, unknown> = {}, ifMatch: string | null = TOKEN) => applyPriceProposals(VERSION, {
  target_updated_at: TOKEN, operation_key: CLIENT_KEY, selections: [selection], ...extra,
}, ifMatch);

async function refusal(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
  return null;
}

/** A sold line of an issued estimate, same article and unit as the draft's line. */
const soldLine = (versionId: string, id: string) => line(id, { version_id: versionId, unit_price_ht_cents: 245, pu_ht_cents: 400 });
const source = (index: number, extra: Partial<SourceVersion> = {}): SourceVersion => {
  const id = `60000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  return { id, items: [soldLine(id, `70000000-0000-4000-8000-${String(index).padStart(12, "0")}`)], ...extra };
};
const previousProposals = (preview: Awaited<ReturnType<typeof previewPriceProposals>>) =>
  preview.lines.find((entry) => entry.line_id === LINE)!.proposals.filter((proposal) => proposal.source === "previous_estimate");

beforeEach(() => {
  mocks.status = "draft";
  mocks.updatedAt = TOKEN;
  mocks.role = "engineer";
  mocks.lockHeld = true;
  mocks.sources = [];
  mocks.receipt.mockReset().mockResolvedValue(null);
  mocks.items = [line(LINE), line(PRICED, { unit_price_ht_cents: 500 }), line(METRES, { unit_code: "ml" })];
  mocks.suggest.mockReset().mockResolvedValue({ query: "", stale_price_days: 180, suggestions: [suggestion] });
  mocks.writerPu = 319;
  mocks.writerRefuses = false;
  mocks.executeEstimateBatch.mockReset().mockImplementation(async (_version: string, operations: Array<{ id: string }>,
    options: { dryRun?: boolean }) => {
    if (options.dryRun && mocks.writerRefuses) {
      return { committed: false, version: { id: VERSION, updated_at: TOKEN },
        results: [{ index: 0, op: "update", status: "error", code: "SUPPLIER_PRICE_UNAVAILABLE", message: "Offre indisponible." }] };
    }
    if (options.dryRun) {
      return { committed: false, version: { id: VERSION, updated_at: TOKEN },
        results: operations.map((_operation, index) => ({ index, op: "update", status: "ok", data: { dry_run: true } })),
        preview: { before_basis: "computed", total_ht_cents: { before: 100000, after: 100000 },
          lines: operations.map((operation) => ({ item_id: operation.id, before: { pu_ht_cents: 0, line_total_ht_cents: 0 },
            after: { pu_ht_cents: mocks.writerPu, line_total_ht_cents: 0 } })) } };
    }
    return { committed: true, version: { id: VERSION, updated_at: "2026-12-09T08:05:00Z" },
      results: operations.map((operation, index) => ({ index, status: "ok", data: { item: { id: operation.id, pu_ht_cents: mocks.writerPu } } })) };
  });
});

type BatchCall = [string, Array<{ op: string; id: string; data: Record<string, unknown> }>, { dryRun?: boolean; concurrencyToken?: string }];
const batchCalls = () => mocks.executeEstimateBatch.mock.calls as BatchCall[];
const commits = () => batchCalls().filter(([, , options]) => !options.dryRun);

describe("previewPriceProposals", () => {
  it("searches only lines without price and prices them in their own unit, PU and gross in integer cents", async () => {
    const preview = await previewPriceProposals(VERSION);
    expect(preview.searched_line_count).toBe(2);
    const byLine = new Map(preview.lines.map((entry) => [entry.line_id, entry]));
    expect(byLine.has(PRICED)).toBe(false);
    expect(byLine.get(METRES)?.proposals).toEqual([]);
    expect(byLine.get(LINE)?.proposals[0]).toMatchObject({
      proposal_id: `offer:${OFFER}`, source: "supplier_offer", confidence: "high", supply_cost_cents: 245, pu_ht_cents: 319,
      line_gross_ht_cents: 3828, scope: "supply_only", supplier_name: "Négoce Fictif",
    });
    expect(byLine.get(LINE)?.current_gross_ht_cents).toBe(0);
    expect(batchCalls().map(([, , options]) => options)).toEqual([expect.objectContaining({ dryRun: true, concurrencyToken: TOKEN })]);
    expect(commits()).toHaveLength(0);
  });

  it("gives a line without a family the one its article declares", async () => {
    const family = "80000000-0000-4000-8000-000000000001";
    mocks.suggest.mockResolvedValue({ query: "", stale_price_days: 180,
      suggestions: [{ ...suggestion, product_supply_type_id: family, product_type: "Pièce sans famille" }] });
    await previewPriceProposals(VERSION);
    expect(mocks.executeEstimateBatch.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ op: "update", id: LINE, data: expect.objectContaining({ supply_type_id: family }) })]);
  });

  it("shows the PU the writer would write (automatic K FO included) and its gross from that PU", async () => {
    mocks.writerPu = 331;
    const preview = await previewPriceProposals(VERSION);
    expect(preview.lines.find((entry) => entry.line_id === LINE)?.proposals[0]).toMatchObject({
      pu_ht_cents: 331, line_gross_ht_cents: 3972,
    });
  });

  it("does not offer a price the writer refuses", async () => {
    mocks.writerRefuses = true;
    const preview = await previewPriceProposals(VERSION);
    expect(preview.lines.find((entry) => entry.line_id === LINE)?.proposals).toEqual([]);
    expect(commits()).toHaveLength(0);
  });

  it("keeps sources in the draft's currency only: an issued estimate or an offer in USD is left out", async () => {
    mocks.sources = [source(1, { currency: "USD" })];
    mocks.suggest.mockResolvedValue({ query: "", stale_price_days: 180, suggestions: [{ ...suggestion, currency: "USD" }] });
    const preview = await previewPriceProposals(VERSION);
    expect(preview.sources.previous_estimates).toEqual([]);
    expect(preview.lines.find((entry) => entry.line_id === LINE)?.proposals).toEqual([]);
    mocks.sources = [source(1, { currency: "eur" })];
    expect(previousProposals(await previewPriceProposals(VERSION))).toHaveLength(1);
  });

  it("reads issued estimates past the first twenty until it finds an engine-3 source", async () => {
    mocks.sources = [...Array.from({ length: 24 }, (_, index) => source(index + 1, { engine: 2 })), source(25)];
    const preview = await previewPriceProposals(VERSION);
    expect(preview.sources.previous_estimates.map((entry) => entry.version_id)).toEqual([source(25).id]);
    const sold = source(25).items![0] as { id: string };
    expect(previousProposals(preview)[0]).toMatchObject({ proposal_id: `estimate-line:${sold.id}` });
  });

  it("marks the search partial when an issued estimate cannot be read, but not for an access refusal", async () => {
    mocks.sources = [source(1, { error: { status: 500 } }), source(2, { error: { status: 404 } }), source(3)];
    const preview = await previewPriceProposals(VERSION);
    expect(preview.sources.unreadable_previous_estimates).toBe(1);
    expect(preview.sources.previous_estimates.map((entry) => entry.version_id)).toEqual([source(3).id]);
  });

  it("refuses a reader, or a page without the draft's lease, before any search", async () => {
    mocks.role = "viewer";
    expect(await refusal(() => previewPriceProposals(VERSION))).toBe("ESTIMATE_WRITE_ROLE_REQUIRED");
    mocks.role = "engineer";
    mocks.lockHeld = false;
    expect(await refusal(() => previewPriceProposals(VERSION))).toBe("LOCK_REQUIRED");
    expect(mocks.suggest).not.toHaveBeenCalled();
    expect(batchCalls()).toHaveLength(0);
  });

  it("never searches an issued version", async () => {
    mocks.status = "sent";
    expect(await refusal(() => previewPriceProposals(VERSION))).toBe("READ_ONLY");
    expect(mocks.suggest).not.toHaveBeenCalled();
  });
});

describe("applyPriceProposals", () => {
  it("writes the confirmed offer in one atomic batch at the draft's token", async () => {
    const result = await apply();
    expect(result).toMatchObject({ applied_count: 1, lines: [{ line_id: LINE, pu_ht_cents: 319 }] });
    expect(commits()).toHaveLength(1);
    const [, operations, options] = commits()[0]!;
    // The write's key is derived from the client's key and the request's fingerprint, and looked up first.
    const { operationKey } = options as { operationKey: string };
    expect(options).toMatchObject({ concurrencyToken: TOKEN });
    expect(operationKey).toMatch(UUID);
    expect(operationKey).not.toBe(CLIENT_KEY);
    expect(mocks.receipt).toHaveBeenCalledWith(VERSION, operationKey);
    const [, simulated, simulation] = batchCalls()[0]!;
    expect(simulation).toMatchObject({ dryRun: true, concurrencyToken: TOKEN });
    expect({ ...simulated[0]!.data, fo_price_origin: null }).toEqual({ ...operations[0]!.data, fo_price_origin: null });
    expect(operations).toEqual([{ op: "update", id: LINE, data: expect.objectContaining({
      pricing_status: "priced", unit_price_ht_cents: 245, product_id: PRODUCT, selected_supplier_price_id: OFFER,
      fo_price_origin: expect.objectContaining({ kind: "supplier", source_id: OFFER }),
    }) }]);
    expect(operations[0]!.data).not.toHaveProperty("title");
    expect(operations[0]!.data).not.toHaveProperty("unit_code");
    expect(operations[0]!.data).not.toHaveProperty("quantity");
    // A second copy of the same request writes the very same operations, FO selection token included.
    await apply();
    expect(commits()[1]![1]).toEqual(operations);
    expect(commits()[1]![2]).toMatchObject({ operationKey });
  });

  it("refuses without writing: issued version, changed draft, priced line, other unit, changed price", async () => {
    mocks.status = "accepted";
    expect(await refusal(() => apply())).toBe("READ_ONLY");
    mocks.status = "draft";
    expect(await refusal(() => apply({ target_updated_at: "2026-12-09T08:01:00Z" }))).toBe("PRICE_PROPOSAL_TARGET_CHANGED");
    expect(await refusal(() => apply({ selections: [{ ...selection, line_id: PRICED }] }))).toBe("PRICE_PROPOSAL_LINE_ALREADY_PRICED");
    expect(await refusal(() => apply({ selections: [{ ...selection, line_id: METRES }] }))).toBe("PRICE_PROPOSAL_STALE");
    expect(await refusal(() => apply({ selections: [{ ...selection, expected_pu_ht_cents: 318 }] }))).toBe("PRICE_PROPOSAL_PRICE_CHANGED");
    mocks.suggest.mockResolvedValue({ query: "", stale_price_days: 180, suggestions: [{ ...suggestion, adjusted_unit_price_cents: 250 }] });
    expect(await refusal(() => apply())).toBe("PRICE_PROPOSAL_PRICE_CHANGED");
    expect(commits()).toHaveLength(0);
  });

  it("replays only the very same request: its first success, with the original token now old", async () => {
    const first = await apply();
    const [, operations, options] = commits()[0]!;
    const { operationKey } = options as { operationKey: string };
    mocks.receipt.mockImplementation(async (_version: string, key: string) => key !== operationKey ? null : {
      committed: true, replayed: false, version: { id: VERSION, updated_at: "2026-12-09T08:05:00Z" },
      receipt: { expected_updated_at: TOKEN, operations },
      results: [{ index: 0, op: "update", status: "ok", data: { item: { id: LINE, pu_ht_cents: 319 } } }],
    });
    // The write moved the draft's token and priced the line; the retry still carries the search's token as If-Match.
    mocks.updatedAt = "2026-12-09T08:05:00Z";
    mocks.items = [line(LINE, { unit_price_ht_cents: 245, selected_supplier_price_id: OFFER, product_id: PRODUCT })];
    expect(await apply()).toEqual(first);
    // Under the same client key, a request that differs by its PU alone or its source alone is never replayed.
    expect(await refusal(() => apply({ selections: [{ ...selection, expected_pu_ht_cents: 320 }] }))).toBe("PRICE_PROPOSAL_TARGET_CHANGED");
    expect(await refusal(() => apply({ selections: [{ ...selection, proposal_id: `offer:${OTHER_OFFER}` }] })))
      .toBe("PRICE_PROPOSAL_TARGET_CHANGED");
    expect(commits()).toHaveLength(1);
    expect(new Set(mocks.receipt.mock.calls.map(([, key]) => key)).size).toBe(3);
  });

  it("applies an issued estimate's price across equivalent unit spellings, and still refuses another unit", async () => {
    mocks.suggest.mockResolvedValue({ query: "", stale_price_days: 180, suggestions: [] });
    const sold = "70000000-0000-4000-8000-000000000099";
    for (const [lineUnit, soldUnit] of [["Pce", "u"], ["m.l.", "ml"]] as const) {
      mocks.items = [line(LINE, { unit_code: lineUnit })];
      mocks.sources = [source(1, { items: [{ ...soldLine(source(1).id, sold), unit_code: soldUnit }] })];
      const [proposal] = previousProposals(await previewPriceProposals(VERSION));
      expect(proposal).toMatchObject({ proposal_id: `estimate-line:${sold}`, supply_cost_cents: 245 });
      const result = await apply({ selections: [{ line_id: LINE, proposal_id: proposal!.proposal_id,
        expected_supply_cost_cents: proposal!.supply_cost_cents, expected_pu_ht_cents: proposal!.pu_ht_cents }] });
      expect(result).toMatchObject({ applied_count: 1, lines: [{ line_id: LINE, proposal_id: proposal!.proposal_id }] });
      // The line keeps its own unit spelling: the unit is never written.
      expect(commits().at(-1)![1][0]!.data).not.toHaveProperty("unit_code");
    }
    mocks.items = [line(LINE, { unit_code: "ens" })];
    mocks.sources = [source(1)];
    expect(previousProposals(await previewPriceProposals(VERSION))).toEqual([]);
  });

  it("matches line and proposal ids whatever their case, like the fingerprint", async () => {
    const upper = { ...selection, line_id: LINE.toUpperCase(), proposal_id: `offer:${OFFER.toUpperCase()}` };
    expect(await apply({ selections: [upper] }))
      .toMatchObject({ applied_count: 1, lines: [{ line_id: LINE, proposal_id: `offer:${OFFER}`, pu_ht_cents: 319 }] });
    // The same request in lower case is the same write, under the same key.
    await apply();
    expect(commits()).toHaveLength(2);
    expect(commits()[1]).toEqual(commits()[0]);
  });

  it("requires If-Match before reading any receipt", async () => {
    mocks.receipt.mockResolvedValue({ committed: true });
    expect(await refusal(() => apply({}, null))).toBe("VERSION_TOKEN_REQUIRED");
    expect(await refusal(() => apply({}, " "))).toBe("VERSION_TOKEN_REQUIRED");
    expect(mocks.receipt).not.toHaveBeenCalled();
    expect(batchCalls()).toHaveLength(0);
  });

  it("compares the search's token to the microsecond", async () => {
    const saved = "2026-12-09T08:00:00.000002Z";
    mocks.updatedAt = saved;
    expect(await refusal(() => apply({ target_updated_at: "2026-12-09T08:00:00.000001Z" }, saved))).toBe("PRICE_PROPOSAL_TARGET_CHANGED");
    expect(commits()).toHaveLength(0);
    expect(await apply({ target_updated_at: saved }, saved)).toMatchObject({ applied_count: 1 });
  });

  it("refuses without writing when the writer would now write another PU than the one confirmed", async () => {
    mocks.writerPu = 331;
    expect(await refusal(() => apply())).toBe("PRICE_PROPOSAL_PRICE_CHANGED");
    mocks.writerRefuses = true;
    expect(await refusal(() => apply({ selections: [{ ...selection, expected_pu_ht_cents: 331 }] }))).toBe("PRICE_PROPOSAL_STALE");
    expect(commits()).toHaveLength(0);
  });
});
