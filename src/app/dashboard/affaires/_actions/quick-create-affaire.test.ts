import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(),
}));

vi.mock("@/lib/estimates/version-creation-server", () => ({
  createEstimate: vi.fn(),
}));

import { initializeAffaireDraft } from "@/app/dashboard/affaires/_actions/quick-create-affaire";
import { createEstimate } from "@/lib/estimates/version-creation-server";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const IMPORT_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_PROJECT_ID = "55555555-5555-4555-8555-555555555555";
const CREATED_PROJECT_ID = "77777777-7777-4777-8777-777777777777";
const CREATED_VERSION_ID = "88888888-8888-4888-8888-888888888888";

function createMembershipBuilder(role: "engineer" | "admin" | "viewer") {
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

function createImportSelectBuilder(projectId: string | null) {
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
    },
    error: null,
  });

  return builder;
}

/** Company with no overrides for the sale coefficients. */
const DEFAULT_COEFFICIENT_POLICY = {
  tenant_id: TENANT_ID,
  new_estimate_calc_engine: 3,
  default_sale_coefficient_fo: null,
  default_sale_coefficient_mo: null,
  allowed_tax_rates_bp: [2000, 1000, 550, 210],
};

function createDefaultCoefficientPolicyBuilder() {
  const builder = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn().mockResolvedValue({ data: DEFAULT_COEFFICIENT_POLICY, error: null }) };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  return builder;
}

function createSupabaseStub(input: {
  role: "engineer" | "admin" | "viewer";
  importProjectId?: string | null;
  createdProjectId?: string;
  rpcResult?: { data: unknown; error: unknown };
}) {
  const membershipBuilder = createMembershipBuilder(input.role);
  const importBuilder =
    input.importProjectId !== undefined
      ? createImportSelectBuilder(input.importProjectId)
      : null;
  const tableQueues: Record<string, unknown[]> = {
    tenant_memberships: [membershipBuilder],
    dpgf_imports: importBuilder ? [importBuilder] : [],
  };

  const supabase = {
    auth: {
      getUser: vi.fn().mockResolvedValue({
        data: { user: { id: USER_ID } },
        error: null,
      }),
    },
    from: vi.fn((table: string) => {
      // Sous-lot 2.10a : politique de calcul relue par chaque action de création ; politique 2 explicite (2.10b).
      if (table === "tenant_calc_policies") return createDefaultCoefficientPolicyBuilder();
      const queue = tableQueues[table] ?? [];
      const builder = queue.shift();
      if (!builder) {
        throw new Error(`Unexpected table access: ${table}`);
      }
      return builder;
    }),
    rpc: vi.fn().mockResolvedValue(
      input.rpcResult ?? {
        data: [],
        error: null,
      }
    ),
  };

  return {
    supabase,
  };
}

describe("initializeAffaireDraft", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createEstimate).mockResolvedValue({
      project: { id: CREATED_PROJECT_ID },
      version: { id: CREATED_VERSION_ID },
    } as never);
  });
  it("refuses an import already linked to another project", async () => {
    const { supabase } = createSupabaseStub({
      role: "engineer",
      importProjectId: OTHER_PROJECT_ID,
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      initializeAffaireDraft({
        projectName: "Affaire conflict",
        linkImportId: IMPORT_ID,
      })
    ).resolves.toEqual({ ok: false, message: "Cet import est déjà lié à une autre affaire." });

    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("refuses the viewer role", async () => {
    const { supabase } = createSupabaseStub({
      role: "viewer",
      createdProjectId: CREATED_PROJECT_ID,
    });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);

    await expect(
      initializeAffaireDraft({
        projectName: "Affaire viewer",
      })
    ).resolves.toEqual({ ok: false, message: "Votre rôle ne permet pas cette action. Demandez à un administrateur." });
    expect(createEstimate).not.toHaveBeenCalled();
  });

  it("names a fiche client that cannot be linked, and throws when it could not be checked", async () => {
    const CUSTOMER_ID = "99999999-9999-4999-8999-999999999999";
    const create = (answer: { data: unknown; error: unknown }) => {
      const { supabase } = createSupabaseStub({ role: "engineer" });
      const from = supabase.from.getMockImplementation()!;
      const customers = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn().mockResolvedValue(answer) };
      customers.select.mockReturnValue(customers);
      customers.eq.mockReturnValue(customers);
      supabase.from.mockImplementation((table) => (table === "customers" ? customers : from(table)) as never);
      vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
      return initializeAffaireDraft({ projectName: "Affaire fictive", customerId: CUSTOMER_ID });
    };
    await expect(create({ data: null, error: null }))
      .resolves.toEqual({ ok: false, message: "Cette fiche client n'existe pas dans votre entreprise." });
    await expect(create({ data: null, error: { message: "connection reset" } })).rejects.toThrow();
    expect(createEstimate).not.toHaveBeenCalled();
  });

  it("asks for the fiche client of a recipient given alone, and to sign in again once the session ended", async () => {
    const { supabase } = createSupabaseStub({ role: "engineer" });
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await expect(initializeAffaireDraft({ projectName: "Affaire fictive", customerContactId: IMPORT_ID }))
      .resolves.toEqual({ ok: false, message: "Choisissez la fiche client du destinataire." });
    supabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: null } as never);
    await expect(initializeAffaireDraft({ projectName: "Affaire fictive" }))
      .resolves.toEqual({ ok: false, message: "Session expirée. Reconnectez-vous." });
  });

  it("throws when Auth does not answer, instead of asking to sign in again", async () => {
    const { supabase } = createSupabaseStub({ role: "engineer" });
    supabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: new AuthRetryableFetchError("fetch failed", 503) } as never);
    vi.mocked(createSupabaseServerClient).mockResolvedValue(supabase as never);
    await expect(initializeAffaireDraft({ projectName: "Affaire fictive" })).rejects.toThrow("Auth did not answer.");
    expect(createEstimate).not.toHaveBeenCalled();
  });

  it("still throws an unexpected failure of the creation", async () => {
    vi.mocked(createSupabaseServerClient).mockResolvedValue(createSupabaseStub({ role: "engineer" }).supabase as never);
    vi.mocked(createEstimate).mockRejectedValueOnce(new Error("connection reset"));
    await expect(initializeAffaireDraft({ projectName: "Affaire fictive" })).rejects.toThrow("connection reset");
  });
});
