import { createHash } from "node:crypto";

import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

vi.mock("@/lib/mappings/server", () => ({
  createMapping: vi.fn(),
}));

vi.mock("@/lib/estimates/canonical-creation", () => ({
  persistCanonicalEstimate: vi.fn(),
}));

const serviceRpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({ rpc: serviceRpc }),
}));

import { confirmUnifiedImportFlow, previewUnifiedImportFlowLines } from "@/app/dashboard/affaires/_actions/import-flow";
import { createMapping } from "@/lib/mappings/server";
import { persistCanonicalEstimate } from "@/lib/estimates/canonical-creation";
import { accepted } from "@/lib/http/action-refusal";
import { badRequest, conflict } from "@/lib/http/api-error";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const IMPORT_ID = "33333333-3333-4333-8333-333333333333";
const PROJECT_ID = "44444444-4444-4444-8444-444444444444";
const OTHER_PROJECT_ID = "55555555-5555-4555-8555-555555555555";
const VERSION_ID = "66666666-6666-4666-8666-666666666666";
// The database's digests (public.dpgf_import_rows_sha256): the one the structure preview handed to the form, and the one
// the database gives of the rows a confirmation has just written. The server never computes one.
const PREVIEW_DIGEST = "a".repeat(64);
const WRITTEN_DIGEST = "b".repeat(64);
const LATEST_MAPPING_ID = "99999999-9999-4999-8999-999999999999";
// The answer of public.dpgf_import_review_state: the latest mapping and the digest of the import's rows, read together.
const reviewState = (mappingId: string | null, digest: string) =>
  ({ data: [{ mapping_id: mappingId, column_mapping: {}, rows_sha256: digest }], error: null });
// A stand-in for the database's digest of the stored rows (any value that changes with them): the server never
// computes one, the tests only need the database's answer to follow its rows.
const storedRowsDigest = (rows: unknown[]) => createHash("sha256").update(JSON.stringify(rows)).digest("hex");

function createMembershipBuilder(role: "engineer" | "admin" = "engineer") {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
  };

  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.order.mockReturnValue(builder);
  builder.limit.mockResolvedValue({
    data: [{ tenant_id: TENANT_ID, role }],
    error: null,
  });

  return builder;
}

// The column mapping of the fixtures and a mapped row as the mapping writer stores it: the raw row and the mapping
// applied to it.
const COLUMNS = { Designation: "designation", Qte: "quantity", U: "unit", PU: "unit_price_ht" } as const;
function storedRow(index: number, raw: Record<string, string | number | null>, columns: Record<string, string> = COLUMNS) {
  return {
    id: `mapped-${index}`,
    raw_row_id: `raw-${index}`,
    payload: {
      raw_row_id: `raw-${index}`,
      row_index: index,
      raw_row: raw,
      mapped_row: Object.fromEntries(Object.entries(columns).flatMap(([source, target]) =>
        source in raw ? [[target, raw[source]]] : [])),
    },
  };
}

function createImportSelectBuilder(projectId: string | null, rowCount = 1) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(),
  };

  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.maybeSingle.mockResolvedValue({
      data: {
        id: IMPORT_ID,
        tenant_id: TENANT_ID,
        user_id: USER_ID,
        project_id: projectId,
        filename: "dpgf.xlsx",
        row_count: rowCount,
    },
    error: null,
  });

  return builder;
}

function createProjectSelectBuilder(found = true) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(),
  };

  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.maybeSingle.mockResolvedValue({
    data: found ? { id: PROJECT_ID } : null,
    error: null,
  });

  return builder;
}

function createLatestMappingBuilder(mappingId: string | null) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    maybeSingle: vi.fn(),
  };

  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.order.mockReturnValue(builder);
  builder.limit.mockReturnValue(builder);
  builder.maybeSingle.mockResolvedValue({
    data: mappingId ? { id: mappingId, column_mapping: COLUMNS } : null,
    error: null,
  });

  return builder;
}

/** The database's reader of an import's mapped rows; the rows are read when the action asks for them. */
function createMappedRowsReader(rows: unknown[]) {
  return vi.fn(async () => ({ data: [...rows], error: null }));
}

function createVersionContextBuilder(
  sourceVersionId: string | null = null,
  marginMultiplier = 1.2,
  taxRateBp = 2000
) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    maybeSingle: vi.fn(),
  };

  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.order.mockReturnValue(builder);
  builder.limit.mockReturnValue(builder);
  builder.maybeSingle.mockResolvedValue({
    data: {
      id: sourceVersionId,
      margin_multiplier: marginMultiplier,
      tax_rate_bp: taxRateBp,
    },
    error: null,
  });

  return builder;
}

// A company without explicit coefficients uses the current engine defaults.
function createCalcPolicyBuilder(
  policy: { engine: number; fo: number | null; mo: number | null } | null = { engine: 3, fo: null, mo: null },
) {
  const builder = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(),
  };

  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  builder.maybeSingle.mockResolvedValue({
    data: policy
      ? {
          tenant_id: TENANT_ID,
          new_estimate_calc_engine: policy.engine,
          default_sale_coefficient_fo: policy.fo,
          default_sale_coefficient_mo: policy.mo,
          allowed_tax_rates_bp: [2000],
        }
      : null,
    error: null,
  });

  return builder;
}

function createSupabaseStub(input: {
  membershipBuilder: ReturnType<typeof createMembershipBuilder>;
  importBuilder?: ReturnType<typeof createImportSelectBuilder>;
  projectBuilder?: ReturnType<typeof createProjectSelectBuilder>;
  latestMappingBuilder?: ReturnType<typeof createLatestMappingBuilder>;
  mappedRowsReader?: ReturnType<typeof createMappedRowsReader>;
  versionContextBuilder?: ReturnType<typeof createVersionContextBuilder>;
  calcPolicyBuilder?: ReturnType<typeof createCalcPolicyBuilder>;
  rpcResult?: {
    data: unknown;
    error: unknown;
  };
}) {
  const tableQueues: Record<string, unknown[]> = {
    tenant_memberships: [input.membershipBuilder],
    dpgf_imports: input.importBuilder ? [input.importBuilder] : [],
    estimate_projects: input.projectBuilder ? [input.projectBuilder] : [],
    dpgf_mappings: input.latestMappingBuilder ? [input.latestMappingBuilder] : [],
    estimate_versions: input.versionContextBuilder ? [input.versionContextBuilder] : [],
    tenant_calc_policies: [input.calcPolicyBuilder ?? createCalcPolicyBuilder()],
  };

  const supabase = {
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: USER_ID } },
        error: null,
      }),
    },
    from: vi.fn((table: string) => {
      const queue = tableQueues[table] ?? [];
      const builder = queue.shift();
      if (!builder) {
        throw new Error(`Unexpected table access: ${table}`);
      }
      return builder;
    }),
    rpc: vi.fn((name: string) => name === "read_dpgf_mapped_rows" && input.mappedRowsReader
      ? input.mappedRowsReader()
      : Promise.resolve(input.rpcResult ?? { data: [], error: null })),
  };

  return supabase;
}

// The mapped rows as these cases always stored them (a mapped row, no raw row in its payload).
const ORIGINAL_ROWS = [
  {
    id: "mapped-1",
    payload: {
      row_index: 1,
      mapped_row: {
        designation: "Poste A",
        quantity: "1",
        unit_price_ht: "100",
      },
    },
  },
];

describe("confirmUnifiedImportFlow", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    serviceRpc.mockImplementation(async (name: string) => name === "dpgf_import_review_state"
      ? reviewState(LATEST_MAPPING_ID, PREVIEW_DIGEST) : { data: null, error: null });
    vi.mocked(createMapping).mockResolvedValue({
      mapping: {
        id: "mapping-created",
      },
    } as never);
    vi.mocked(persistCanonicalEstimate).mockResolvedValue({
      project: { id: PROJECT_ID },
      version: {
        id: VERSION_ID,
        total_ht_cents: 22000,
        total_tax_cents: 4400,
        total_ttc_cents: 26400,
      },
      insertedLineCount: 1,
      insertedSectionCount: 1,
      rootSectionId: "77777777-7777-4777-8777-777777777777",
    } as never);
  });

  it("refuses version creation when the previewed carry-over source version changed", async () => {
    const currentSourceVersionId = "77777777-7777-4777-8777-777777777777";
    const previewSourceVersionId = "88888888-8888-4888-8888-888888888888";
    const supabase = createSupabaseStub({
      membershipBuilder: createMembershipBuilder(),
      importBuilder: createImportSelectBuilder(PROJECT_ID),
      projectBuilder: createProjectSelectBuilder(true),
      latestMappingBuilder: createLatestMappingBuilder("mapping-latest"),
      mappedRowsReader: createMappedRowsReader(ORIGINAL_ROWS),
      versionContextBuilder: createVersionContextBuilder(currentSourceVersionId, 1, 2000),
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      confirmUnifiedImportFlow({
        importId: IMPORT_ID,
        projectId: PROJECT_ID,
        createEstimate: true,
        previewSourceVersionId,
        rowsDigest: PREVIEW_DIGEST,
        reviewedMappingId: LATEST_MAPPING_ID,
      })
    ).resolves.toEqual({
      ok: false, message: "La version source du métré a changé. Rechargez la confirmation avant de créer le chiffrage.",
    });

    expect(supabase.rpc.mock.calls.map(([name]) => name)).toEqual(["read_dpgf_mapped_rows"]);
  });

  it("keeps version creation non-blocking when takeoff carry-over cannot be resolved", async () => {
    const sourceVersionId = "77777777-7777-4777-8777-777777777777";
    const supabase = createSupabaseStub({
      membershipBuilder: createMembershipBuilder(),
      importBuilder: createImportSelectBuilder(PROJECT_ID),
      projectBuilder: createProjectSelectBuilder(true),
      latestMappingBuilder: createLatestMappingBuilder("mapping-latest"),
      mappedRowsReader: createMappedRowsReader(ORIGINAL_ROWS),
      versionContextBuilder: createVersionContextBuilder(sourceVersionId, 1, 2000),
      rpcResult: {
        data: [
          {
            version_id: VERSION_ID,
            section_id: "77777777-7777-4777-8777-777777777777",
            inserted_count: 1,
            total_ht_cents: 10000,
            total_tax_cents: 2000,
            total_ttc_cents: 12000,
          },
        ],
        error: null,
      },
    });

    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    vi.mocked(persistCanonicalEstimate).mockResolvedValueOnce({
      project: { id: PROJECT_ID },
      version: {
        id: VERSION_ID,
        total_ht_cents: 10000,
        total_tax_cents: 2000,
        total_ttc_cents: 12000,
      },
      insertedLineCount: 1,
      insertedSectionCount: 1,
      rootSectionId: "77777777-7777-4777-8777-777777777777",
    } as never);

    const result = accepted(await confirmUnifiedImportFlow({
      importId: IMPORT_ID,
      projectId: PROJECT_ID,
      createEstimate: true,
      previewSourceVersionId: sourceVersionId,
      rowsDigest: PREVIEW_DIGEST,
      reviewedMappingId: LATEST_MAPPING_ID,
    }));

    if (result.mode === "refused") throw new Error(`unexpected refusal: ${result.message}`);
    expect(result.versionId).toBe(VERSION_ID);
    expect(result.totals).toEqual({
      totalHtCents: 10000,
      totalTaxCents: 2000,
      totalTtcCents: 12000,
    });
    expect(result.takeoffCarryOver).toEqual({
      summary: {
        sourceVersionId,
        sourceVersionNumber: null,
        state: "unavailable",
        totalJobs: 0,
        acquiredJobs: 0,
        inProgressJobs: 0,
        actionRequiredJobs: 0,
      },
      linkState: "failed",
      linkedJobs: 0,
      unlinkedJobs: 0,
    });
  });

  it("refuses an import linked to another project", async () => {
    const supabase = createSupabaseStub({
      membershipBuilder: createMembershipBuilder(),
      importBuilder: createImportSelectBuilder(OTHER_PROJECT_ID),
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      confirmUnifiedImportFlow({
        importId: IMPORT_ID,
        projectId: PROJECT_ID,
        createEstimate: true,
        rowsDigest: "0".repeat(64),
      })
    ).resolves.toEqual({ ok: false, message: "Cet import est déjà lié à une autre affaire." });
  });

  // The confirmation of ORIGINAL_ROWS, or of other rows, up to the creation of the version.
  const confirmStored = async (rows: unknown[] = ORIGINAL_ROWS, input: { laborRoleId?: string } = {}) => {
    const supabase = createSupabaseStub({
      membershipBuilder: createMembershipBuilder(),
      importBuilder: createImportSelectBuilder(PROJECT_ID),
      projectBuilder: createProjectSelectBuilder(true),
      latestMappingBuilder: createLatestMappingBuilder(LATEST_MAPPING_ID),
      mappedRowsReader: createMappedRowsReader(rows),
      versionContextBuilder: createVersionContextBuilder(null, 1, 2000),
    });
    // The labour roles are read last: the affaire's owner, then the owner's active roles (none here).
    const from = supabase.from.getMockImplementation()!;
    let projectReads = 0;
    supabase.from.mockImplementation((table: string) => {
      if (table === "estimate_projects" && projectReads++ > 0) {
        const owner = createProjectSelectBuilder(true);
        owner.maybeSingle.mockResolvedValue({ data: { user_id: USER_ID }, error: null } as never);
        return owner;
      }
      if (table !== "labor_roles") return from(table);
      const roles = { select: vi.fn(), eq: vi.fn(), order: vi.fn(async () => ({ data: [], error: null })) };
      roles.select.mockReturnValue(roles);
      roles.eq.mockReturnValue(roles);
      return roles;
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    return confirmUnifiedImportFlow({ importId: IMPORT_ID, projectId: PROJECT_ID, createEstimate: true,
      rowsDigest: PREVIEW_DIGEST, reviewedMappingId: LATEST_MAPPING_ID, ...input });
  };

  it("says which columns to check when no row gives a line", async () => {
    await expect(confirmStored([{ id: "mapped-1", payload: { row_index: 1, mapped_row: {} } }])).resolves.toEqual({
      ok: false, message: "Aucune ligne valide à insérer pour créer le chiffrage. Vérifiez les colonnes associées.",
    });
    expect(persistCanonicalEstimate).not.toHaveBeenCalled();
  });

  it.each([
    ["no role has the workbook's rate", [{ id: "rate", payload: { row_index: 1, mapped_row: { param_hourly_rate: 40 } } }], {},
      /^Choisissez le rôle de main-d’œuvre des heures importées : le taux horaire du classeur \(40,00 €\/h\) ne désigne pas/u],
    ["the chosen role is no longer active", [], { laborRoleId: OTHER_PROJECT_ID },
      /^Le rôle de main-d’œuvre choisi n’est pas un rôle actif du propriétaire de l’affaire\. Choisissez-en un autre\.$/u],
  ])("asks for a labour role when %s", async (_name, parameters, choice, message) => {
    const mapped_row = { designation: "Pose", quantity: "1", unit_price_ht: "10", labor_hours_per_unit: "2" };
    await expect(confirmStored([...parameters, { id: "mapped-1", payload: { row_index: 2, mapped_row } }], choice))
      .resolves.toEqual({ ok: false, message: expect.stringMatching(message) });
    expect(persistCanonicalEstimate).not.toHaveBeenCalled();
  });

  it("gives the reason of a creation refused because the company's calculation changed, and throws any other failure", async () => {
    const message = "Le moteur de calcul de l'entreprise a changé. Rechargez la page.";
    vi.mocked(persistCanonicalEstimate).mockRejectedValueOnce(conflict(message, undefined, "CONTEXT_CHANGED"));
    await expect(confirmStored()).resolves.toEqual({ ok: false, message });
    vi.mocked(persistCanonicalEstimate).mockRejectedValueOnce(badRequest("technical_code"));
    await expect(confirmStored()).rejects.toThrow("Impossible de créer la version depuis l'import.");
  });

  it("answers an unknown import and an ended session in French, and throws a failed read or an Auth that does not answer", async () => {
    const run = (result: { data: unknown; error: unknown }, user: unknown = { id: USER_ID }, authError: unknown = null) => {
      const importBuilder = createImportSelectBuilder(PROJECT_ID);
      importBuilder.maybeSingle.mockResolvedValue(result as never);
      const supabase = createSupabaseStub({ membershipBuilder: createMembershipBuilder(), importBuilder });
      supabase.auth.getUser.mockResolvedValue({ data: { user }, error: authError } as never);
      vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
      return confirmUnifiedImportFlow({ importId: IMPORT_ID, projectId: PROJECT_ID, createEstimate: true, rowsDigest: PREVIEW_DIGEST });
    };
    await expect(run({ data: null, error: null })).resolves.toEqual({ ok: false, message: "Import introuvable ou non autorisé." });
    await expect(run({ data: null, error: null }, null)).resolves.toEqual({ ok: false, message: "Session expirée. Reconnectez-vous." });
    await expect(run({ data: null, error: { message: "connection reset" } })).rejects.toThrow();
    await expect(run({ data: null, error: null }, null, new AuthRetryableFetchError("fetch failed", 503)))
      .rejects.toThrow("Auth did not answer.");
  });
});

describe("previewUnifiedImportFlowLines", () => {
  const preview = (importBuilder: ReturnType<typeof createImportSelectBuilder>, projectFound = true) => {
    vi.mocked(createSupabaseServerClient).mockResolvedValue(createSupabaseStub({
      membershipBuilder: createMembershipBuilder(), importBuilder, projectBuilder: createProjectSelectBuilder(projectFound),
    }) as never);
    return previewUnifiedImportFlowLines({ importId: IMPORT_ID, projectId: PROJECT_ID, mapping: { ...COLUMNS } });
  };

  it("answers a refusal with its own sentence", async () => {
    await expect(preview(createImportSelectBuilder(OTHER_PROJECT_ID)))
      .resolves.toEqual({ ok: false, message: "Cet import est déjà lié à une autre affaire." });
    await expect(preview(createImportSelectBuilder(PROJECT_ID), false))
      .resolves.toEqual({ ok: false, message: "Affaire introuvable ou non autorisée." });
  });

  it("still throws a failed read", async () => {
    const importBuilder = createImportSelectBuilder(PROJECT_ID);
    importBuilder.maybeSingle.mockResolvedValue({ data: null, error: { message: "connection reset" } } as never);
    await expect(preview(importBuilder)).rejects.toThrow();
  });
});

// Lot 4 (the affaire's item list): what a confirmation records is bound to the rows it consumed, by the database's digest
// of them (recomputed under the import's lock, in the statement that stores it as the proof). Its refusals are returned
// (a Server Action's thrown message never reaches the member in production).
describe("confirmUnifiedImportFlow — the rows and decisions a confirmation records", () => {
  const FOOTER_SHEET = [
    { Designation: "Tube acier", Qte: 12, U: "ml", PU: 10 },
    { Designation: "Sous-total HT", Qte: null, U: null, PU: 120 },
    { Designation: "PSE 1 : robinet thermostatique", Qte: 4, U: "u", PU: 45 },
    { Designation: "Total HT", Qte: null, U: null, PU: 300 },
  ];
  const WRITTEN_IDS = ["mapped-0", "mapped-1", "mapped-2", "mapped-3"];
  const mappingCreated = { mapping: { id: "mapping-created", column_mapping: COLUMNS }, mapped_row_ids: WRITTEN_IDS };
  const recordCalls = () => serviceRpc.mock.calls.filter(([name]) => name === "record_dpgf_import_confirmation");
  const reviewCalls = () => serviceRpc.mock.calls.filter(([name]) => name === "dpgf_import_review_state");

  function stub(rows: ReturnType<typeof storedRow>[], options: { rowCount?: number; latest?: boolean } = {}) {
    const mappedRowsReader = createMappedRowsReader(rows);
    const supabase = createSupabaseStub({
      membershipBuilder: createMembershipBuilder(),
      importBuilder: createImportSelectBuilder(PROJECT_ID, options.rowCount ?? rows.length),
      projectBuilder: createProjectSelectBuilder(true),
      ...(options.latest ? { latestMappingBuilder: createLatestMappingBuilder("mapping-latest") } : {}),
      mappedRowsReader,
      versionContextBuilder: createVersionContextBuilder(null, 1, 2000),
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    return { supabase, mappedRowsReader };
  }
  const confirm = (createEstimate: boolean) => confirmUnifiedImportFlow({
    importId: IMPORT_ID, projectId: PROJECT_ID, mapping: { ...COLUMNS }, createEstimate,
    structurePlan: { decisions: [] }, rowsDigest: PREVIEW_DIGEST,
  });
  // A confirmation that keeps the import's latest mapping, with what the preview read: that mapping and the digest.
  const keepLatest = (rowsDigest = PREVIEW_DIGEST, reviewedMappingId: string | null = LATEST_MAPPING_ID) =>
    confirmUnifiedImportFlow({ importId: IMPORT_ID, projectId: PROJECT_ID, createEstimate: true,
      structurePlan: { decisions: [] }, rowsDigest, reviewedMappingId });
  // The import's stored rows, read when the action reads them; the database's answer follows them.
  function liveStub(store: ReturnType<typeof storedRow>[]) {
    const supabase = createSupabaseStub({
      membershipBuilder: createMembershipBuilder(),
      importBuilder: createImportSelectBuilder(PROJECT_ID, store.length),
      projectBuilder: createProjectSelectBuilder(true),
      mappedRowsReader: createMappedRowsReader(store),
      versionContextBuilder: createVersionContextBuilder(null, 1, 2000),
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
  }
  const MAPPING_CHANGED = {
    mode: "refused", reason: "mapping_changed", importId: IMPORT_ID,
    message: "Le mappage a changé dans un autre onglet : rechargez-le et vérifiez-le avant de confirmer.",
  };
  const NOT_RECORDED = {
    mode: "refused", reason: "decisions_not_recorded", importId: IMPORT_ID,
    message: "Le mappage est enregistré, mais pas les choix de structure de l’import : confirmez de nouveau pour les enregistrer.",
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createMapping).mockResolvedValue(mappingCreated as never);
    serviceRpc.mockImplementation(async (name: string) => name === "dpgf_import_review_state"
      ? reviewState("mapping-created", WRITTEN_DIGEST) : { data: "confirmation-1", error: null });
    vi.mocked(persistCanonicalEstimate).mockResolvedValue({
      project: { id: PROJECT_ID },
      version: { id: VERSION_ID, total_ht_cents: 12000, total_tax_cents: 2400, total_ttc_cents: 14400 },
      insertedLineCount: 1, insertedSectionCount: 0, rootSectionId: null,
    } as never);
  });

  it("refuses rows another tab's mapping made, before anything is created", async () => {
    // Tab A finished writing its rows under its own mapping (no unit column) after this tab wrote the latest mapping.
    stub([{ ...storedRow(0, FOOTER_SHEET[0], { Designation: "designation", Qte: "quantity", PU: "unit_price_ht" }),
      id: "tab-a-0" }]);
    await expect(confirm(true)).resolves.toEqual(MAPPING_CHANGED);
    expect(persistCanonicalEstimate).not.toHaveBeenCalled();
  });

  it("refuses a replacement still being written: other rows beside the ones it wrote", async () => {
    stub([...FOOTER_SHEET.map((raw, index) => storedRow(index, raw)), { ...storedRow(0, FOOTER_SHEET[0]), id: "tab-a-0" }]);
    await expect(confirm(true)).resolves.toEqual(MAPPING_CHANGED);
    stub([storedRow(0, FOOTER_SHEET[0]), storedRow(1, FOOTER_SHEET[1])], { rowCount: 4 });
    await expect(confirm(false)).resolves.toEqual(MAPPING_CHANGED);
    expect(persistCanonicalEstimate).not.toHaveBeenCalled();
    expect(recordCalls()).toEqual([]);
  });

  it("refuses when another tab's mapping is already the latest right after its own write", async () => {
    stub(FOOTER_SHEET.map((raw, index) => storedRow(index, raw)));
    serviceRpc.mockImplementation(async (name: string) => name === "dpgf_import_review_state"
      ? reviewState("tab-b-mapping", WRITTEN_DIGEST) : { data: "confirmation-1", error: null });
    await expect(confirm(true)).resolves.toEqual(MAPPING_CHANGED);
    expect(persistCanonicalEstimate).not.toHaveBeenCalled();
  });

  it("binds its record to the database's digest of the rows it wrote, read before it reads them", async () => {
    const { mappedRowsReader } = stub(FOOTER_SHEET.map((raw, index) => storedRow(index, raw)));
    await confirm(true);
    expect(reviewCalls()).toEqual([["dpgf_import_review_state", { p_tenant_id: TENANT_ID, p_import_id: IMPORT_ID }]]);
    const digestRead = serviceRpc.mock.invocationCallOrder[serviceRpc.mock.calls.findIndex(([name]) =>
      name === "dpgf_import_review_state")];
    expect(digestRead).toBeLessThan(Math.min(...mappedRowsReader.mock.invocationCallOrder));
    expect(vi.mocked(createMapping).mock.invocationCallOrder[0]).toBeLessThan(digestRead);
    expect(vi.mocked(persistCanonicalEstimate).mock.calls[0]?.[0].importConfirmation?.rowsDigest).toBe(WRITTEN_DIGEST);
  });

  it("returns the French reason when the confirmation's lock finds other rows, not a generic failure", async () => {
    stub(FOOTER_SHEET.map((raw, index) => storedRow(index, raw)));
    vi.mocked(persistCanonicalEstimate).mockRejectedValueOnce(new Error("ESTIMATE_CANONICAL_PERSIST_FAILED", {
      cause: { code: "40001", message: "DPGF_IMPORT_CONFIRMATION_ROWS_CHANGED" },
    }));
    await expect(confirm(true)).resolves.toEqual(MAPPING_CHANGED);
  });

  it("names a creation refused because its imposed sale prices were not stored, not a generic failure", async () => {
    const imposedColumns = { ...COLUMNS, PU: "imposed_pu_ht" };
    stub(FOOTER_SHEET.slice(0, 1).map((raw, index) => storedRow(index, raw, imposedColumns)));
    vi.mocked(createMapping).mockResolvedValueOnce({ mapping: { id: "mapping-created", column_mapping: imposedColumns },
      mapped_row_ids: ["mapped-0"] } as never);
    const projectionMismatch = new Error("ESTIMATE_CANONICAL_PERSIST_FAILED", {
      cause: { code: "22023", message: "ESTIMATE_V3_PROJECTION_MISMATCH" },
    });
    vi.mocked(persistCanonicalEstimate).mockRejectedValueOnce(projectionMismatch);
    await expect(confirmUnifiedImportFlow({ importId: IMPORT_ID, projectId: PROJECT_ID, mapping: { ...imposedColumns },
      createEstimate: true, structurePlan: { decisions: [] }, rowsDigest: PREVIEW_DIGEST })).resolves.toEqual({
      mode: "refused", reason: "imposed_pu_not_recorded", importId: IMPORT_ID,
      message: "Création annulée : les montants calculés n'ont pas pu être enregistrés tels quels. Vérifiez d'abord "
        + "que la migration de l'import à PU imposés est appliquée ; si elle l'est, l'écart vient d'une autre ligne "
        + "(TVA ou total).",
    });
    expect(vi.mocked(persistCanonicalEstimate).mock.calls[0]?.[0].source).toMatchObject({ engine: 3 });
    // Without imposed prices, the same failure stays the generic one.
    stub(FOOTER_SHEET.slice(0, 1).map((raw, index) => storedRow(index, raw)));
    vi.mocked(createMapping).mockResolvedValueOnce({ mapping: { id: "mapping-created", column_mapping: COLUMNS },
      mapped_row_ids: ["mapped-0"] } as never);
    vi.mocked(persistCanonicalEstimate).mockRejectedValueOnce(projectionMismatch);
    await expect(confirm(true)).rejects.toThrow("Impossible de créer la version depuis l'import.");
  });

  it("records the rows it wrote, the footer rows the import left out and the database's digest of them", async () => {
    stub(FOOTER_SHEET.map((raw, index) => storedRow(index, raw)));
    await confirm(true);
    expect(vi.mocked(persistCanonicalEstimate).mock.calls[0]?.[0].importConfirmation).toEqual({
      mappingId: "mapping-created",
      decisions: [],
      exclusions: [
        { rowIndex: 1, reason: "footer" }, { rowIndex: 2, reason: "footer" }, { rowIndex: 3, reason: "footer" },
      ],
      mappedRowIds: WRITTEN_IDS,
      rowsDigest: WRITTEN_DIGEST,
    });
  });

  it("keeps the latest mapping: records the rows the member reviewed, by the preview's mapping and digest", async () => {
    // An older mapping writer stored the mapped fields at the payload's top level, without its raw row.
    const flat = FOOTER_SHEET.map((raw, index) => ({
      id: `mapped-${index}`, raw_row_id: `raw-${index}`,
      payload: { row_index: index, designation: raw.Designation, quantity: raw.Qte, unit: raw.U, unit_price_ht: raw.PU },
    }));
    stub(flat as never);
    serviceRpc.mockImplementation(async (name: string) => name === "dpgf_import_review_state"
      ? reviewState(LATEST_MAPPING_ID, PREVIEW_DIGEST) : { data: "confirmation-1", error: null });
    const result = accepted(await keepLatest());
    expect(result.mode).toBe("version_created");
    expect(createMapping).not.toHaveBeenCalled();
    expect(reviewCalls()).toHaveLength(1);
    expect(vi.mocked(persistCanonicalEstimate).mock.calls[0]?.[0].importConfirmation).toMatchObject({
      mappingId: LATEST_MAPPING_ID, mappedRowIds: ["mapped-0", "mapped-1", "mapped-2", "mapped-3"],
      exclusions: [
        { rowIndex: 1, reason: "footer" }, { rowIndex: 2, reason: "footer" }, { rowIndex: 3, reason: "footer" },
      ],
      rowsDigest: PREVIEW_DIGEST,
    });
  });

  it("does not report a mapping-only confirmation whose decisions were refused after the mapping committed", async () => {
    stub(FOOTER_SHEET.map((raw, index) => storedRow(index, raw)));
    serviceRpc.mockImplementationOnce(async () => reviewState("mapping-created", WRITTEN_DIGEST))
      .mockImplementationOnce(async () => ({ data: null, error: { code: "57014", message: "canceling statement" } }));
    await expect(confirm(false)).resolves.toEqual(NOT_RECORDED);
    expect(createMapping).toHaveBeenCalledTimes(1);

    // Confirming again is the same gesture: the same mapping written again, then its record.
    stub(FOOTER_SHEET.map((raw, index) => storedRow(index, raw)));
    const result = accepted(await confirm(false));
    expect(result.mode).toBe("mapping_only");
    expect(recordCalls()).toHaveLength(2);
    expect(recordCalls()[1]).toEqual(recordCalls()[0]);
    expect(recordCalls()[1]?.[1]).toMatchObject({
      p_mapping_id: "mapping-created", p_decisions: [],
      p_exclusions: [
        { rowIndex: 1, reason: "footer" }, { rowIndex: 2, reason: "footer" }, { rowIndex: 3, reason: "footer" },
      ],
      p_mapped_row_ids: WRITTEN_IDS,
      p_rows_sha256: WRITTEN_DIGEST,
    });
  });

  it("does not report a mapping-only confirmation when the service client throws after the mapping committed", async () => {
    stub(FOOTER_SHEET.map((raw, index) => storedRow(index, raw)));
    serviceRpc.mockImplementationOnce(async () => reviewState("mapping-created", WRITTEN_DIGEST))
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(confirm(false)).resolves.toEqual(NOT_RECORDED);
  });

  it("keeps the latest mapping: a remap after the preview refuses before anything is created", async () => {
    stub(FOOTER_SHEET.map((raw, index) => storedRow(index, raw)));
    // The preview read mapping A and its rows; a remap finished since: the latest mapping is B, its rows others.
    serviceRpc.mockImplementation(async (name: string) => name === "dpgf_import_review_state"
      ? reviewState("88888888-8888-4888-8888-888888888888", WRITTEN_DIGEST) : { data: "confirmation-1", error: null });
    await expect(keepLatest()).resolves.toEqual(MAPPING_CHANGED);
    expect(persistCanonicalEstimate).not.toHaveBeenCalled();
    expect(recordCalls()).toEqual([]);
  });

  it("keeps the latest mapping: a quantity changed after the preview refuses the confirmation", async () => {
    const store = FOOTER_SHEET.map((raw, index) => storedRow(index, raw));
    liveStub(store);
    serviceRpc.mockImplementation(async (name: string) => name === "dpgf_import_review_state"
      ? reviewState(LATEST_MAPPING_ID, storedRowsDigest(store)) : { data: "confirmation-1", error: null });
    const previewed = storedRowsDigest(store);
    // Another tab changes the first row's mapped quantity under its identifier after the member's preview.
    store[0] = { ...store[0], payload: { ...store[0].payload, mapped_row: { ...store[0].payload.mapped_row, quantity: 13 } } };
    await expect(keepLatest(previewed)).resolves.toEqual(MAPPING_CHANGED);
    expect(persistCanonicalEstimate).not.toHaveBeenCalled();
  });

  it("writes the member's mapping: a quantity edited after the preview gives way to the rows it writes", async () => {
    const SHEET = [{ Designation: "Tube acier", Qte: 12, U: "ml", PU: 10 }, { Designation: "Coude", Qte: 4, U: "u", PU: 3 }];
    const store = SHEET.map((raw, index) => storedRow(index, raw));
    // Edited by identifier after the member's preview: the elbow's mapped quantity, 9 instead of the raw 4.
    store[1] = { ...store[1], payload: { ...store[1].payload, mapped_row: { ...store[1].payload.mapped_row, quantity: 9 } } };
    liveStub(store);
    vi.mocked(createMapping).mockImplementation(async () => {
      // The writer replaces every row of the import with the mapping applied to the raw rows.
      store.splice(0, store.length, ...SHEET.map((raw, index) => ({ ...storedRow(index, raw), id: `written-${index}` })));
      return { mapping: { id: "mapping-created", column_mapping: COLUMNS }, mapped_row_ids: ["written-0", "written-1"] } as never;
    });
    serviceRpc.mockImplementation(async (name: string) => name === "dpgf_import_review_state"
      ? reviewState("mapping-created", storedRowsDigest(store)) : { data: "confirmation-1", error: null });
    const result = accepted(await confirm(true));
    expect(result.mode).toBe("version_created");
    const created = vi.mocked(persistCanonicalEstimate).mock.calls[0]?.[0];
    const items = (created?.source as { items: Array<{ title?: string; quantity?: unknown }> }).items;
    expect(items.find((item) => item.title === "Coude")?.quantity).toBe(4);
    expect(created?.importConfirmation).toMatchObject({
      mappedRowIds: ["written-0", "written-1"], rowsDigest: storedRowsDigest(store),
    });
  });

  it("confirms a legacy import whose two excluded rows share a position, keeping both exclusions", async () => {
    // An older writer's flat rows: two totals at the same row index.
    const legacy = [
      { id: "mapped-0", raw_row_id: null, payload: { row_index: 0, designation: "Tube acier", quantity: 12, unit: "ml",
        unit_price_ht: 10 } },
      { id: "mapped-1", raw_row_id: null, payload: { row_index: 3, designation: "Total HT", unit_price_ht: 120 } },
      { id: "mapped-2", raw_row_id: null, payload: { row_index: 3, designation: "Total HT", unit_price_ht: 120 } },
    ];
    stub(legacy as never);
    serviceRpc.mockImplementation(async (name: string) => name === "dpgf_import_review_state"
      ? reviewState(LATEST_MAPPING_ID, PREVIEW_DIGEST) : { data: "confirmation-1", error: null });
    const result = accepted(await keepLatest());
    expect(result.mode).toBe("version_created");
    expect(vi.mocked(persistCanonicalEstimate).mock.calls[0]?.[0].importConfirmation?.exclusions).toEqual([
      { rowIndex: 3, reason: "footer" }, { rowIndex: 3, reason: "footer" },
    ]);
  });
});
