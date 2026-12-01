import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/estimates/read-all-items-server", () => ({ readAllEstimateItems: vi.fn(), assertEstimateVersionUnchanged: vi.fn() }));
vi.mock("@/lib/assistant/workflow-server", async (original) => ({
  ...await original<object>(), requireAssistantMaterialAccess: vi.fn(),
}));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { runAssistantTool, type AssistantTool } from "@/lib/assistant/loop";
import { buildAssistantPageTools, resolveAssistantPageScope, toolForMember, type AssistantWorkflowEvent } from "@/lib/assistant/page-tools";
import type { AssistantSessionContext } from "@/lib/assistant/session-context";
import { buildAssistantTools } from "@/lib/assistant/tools";
import { requireAssistantMaterialAccess } from "@/lib/assistant/workflow-server";
import { getAuthenticatedContext, type TenantRole } from "@/lib/auth/tenant-context";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";

const TENANT = "4f1d8a52-0c11-4b37-9d0f-0a6c2a1e0001";
const USER = "4f1d8a52-0c11-4b37-9d0f-0a6c2a1e0002";
const AFFAIRE = "4f1d8a52-0c11-4b37-9d0f-0a6c2a1e0003";
const OTHER_AFFAIRE = "4f1d8a52-0c11-4b37-9d0f-0a6c2a1e0004";
const VERSION = "4f1d8a52-0c11-4b37-9d0f-0a6c2a1e0005";
const OTHER_VERSION = "4f1d8a52-0c11-4b37-9d0f-0a6c2a1e0006";
const LINE = "4f1d8a52-0c11-4b37-9d0f-0a6c2a1e0007";
const REQUIREMENT = "4f1d8a52-0c11-4b37-9d0f-0a6c2a1e0008";

const version = (id: string, projectId: string) => ({
  id, tenant_id: TENANT, project_id: projectId, status: "sent", calc_engine_version: 3, version_number: 1, variant_label: null,
  title: "Chaufferie", content_revision: 1, updated_at: "2026-12-01T10:00:00Z", currency: "EUR", total_ht_cents: 95_000,
  total_tax_cents: 19_000, total_ttc_cents: 114_000, gross_ht_cents: 95_000, discount_applied_cents: 0, commercial_rounding_cents: 0,
  sale_coefficient_fo: 1, sale_coefficient_mo: 1,
});
const line = {
  id: LINE, item_type: "line", parent_id: null, title: "Radiateur fictif", description: null, position: 1, quantity: 10, unit_code: "u",
  pricing_status: "priced", unit_price_ht_cents: 8_000, k_fo: 1, fo_provision: null, h_mo_per_unit: 0.5, h_mo: 5, k_mo: 1,
  tax_rate_bp: 2000, pu_ht_cents: 9_500, snapshot_pu_ht_cents: 9_500, line_total_ht_cents: 95_000, snapshot_gross_ht_cents: 95_000,
  snapshot_gross_fo_ht_cents: 80_000, snapshot_fo_ht_cents: null, snapshot_mo_ht_cents: null, source_provider: null,
  source_file_name: null, source_page: null, fo_price_origin: null, product_id: null,
};
const report = { items: [{ id: REQUIREMENT, prescription: "Calfeutrement fictif", citation: null }], nextAfterId: null, canDecide: true };

/** The member and the affaire's rows, read through a real client over in-memory tables. */
function setup(role: TenantRole = "engineer") {
  const api = createInMemoryRestApi(
    { estimate_versions: [version(VERSION, AFFAIRE), version(OTHER_VERSION, OTHER_AFFAIRE)] },
    { "rpc/read_assistant_cctp_requirements_to_arbitrate": () => Response.json(report) },
  );
  const member = { userId: USER, tenantId: TENANT, tenantRole: role, supabase: api.client };
  vi.mocked(getAuthenticatedContext).mockResolvedValue(member as never);
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: member,
    project: { id: AFFAIRE, tenant_id: TENANT, user_id: USER, name: "Affaire", reference: null, client_name: null, is_archived: false },
  } as never);
  return { member, requests: api.requests };
}

const names = (tools: AssistantTool[]) => tools.map(({ name }) => name);
const run = (tools: AssistantTool[], name: string, args: unknown = {}) =>
  runAssistantTool(tools.find((tool) => tool.name === name), JSON.stringify(args), new AbortController().signal);

/** The page tools of one written question asked from `context`, with what its page said. */
function pageTools(context: AssistantSessionContext, request: Parameters<typeof resolveAssistantPageScope>[1], options: {
  role?: TenantRole; question?: string; publish?: (event: AssistantWorkflowEvent) => void;
} = {}) {
  const { member, requests } = setup(options.role);
  const scope = resolveAssistantPageScope(context, request, member);
  const projectId = context.kind === "materials" ? undefined : AFFAIRE;
  const reads = projectId ? buildAssistantTools({ context: member as never, projectId }) : [];
  return { requests, ...buildAssistantPageTools({
    member: member as never, projectId, selection: scope.selection, materialProjectId: scope.materialProjectId,
    readLine: toolForMember(member as never, reads.find(({ name }) => name === "lire_ligne_devis")), question: options.question ?? "Une question",
    today: "2026-12-01", output: "text", publish: options.publish ?? vi.fn(),
  }) };
}

describe("page tools of a written or spoken question", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(readAllEstimateItems).mockResolvedValue([line] as never);
    vi.mocked(assertEstimateVersionUnchanged).mockResolvedValue(undefined);
  });

  it("offers each tool, and its rule, only where its condition holds", () => {
    const estimate = { kind: "project", projectId: AFFAIRE, screen: { screen: "estimate_editor", versionId: VERSION } } as const;
    const affaire = { kind: "project", projectId: AFFAIRE, screen: { screen: "affaire" } } as const;
    const materials = { kind: "materials", projectId: AFFAIRE } as const;
    const cases: Array<[string, AssistantSessionContext, Parameters<typeof resolveAssistantPageScope>[1], TenantRole, string[]]> = [
      ["an open estimate", estimate, { selectedLineId: LINE }, "engineer", ["lire_ligne_selectionnee", "revoir_exigences_cctp"]],
      ["an affaire's page without the draft", affaire, { page: "project" }, "engineer", []],
      ["an affaire's page", affaire, { page: "project", materialDraftOnPage: true }, "engineer", ["preparer_demande_materiel"]],
      ["its plans", affaire, { page: "affairePlans", materialDraftOnPage: true }, "engineer", []],
      ["its material requests", materials, { page: "materials", materialDraftOnPage: true }, "admin", ["preparer_demande_materiel"]],
      ["one material request", { ...materials, requestId: REQUIREMENT }, { page: "materials", materialDraftOnPage: true }, "admin", []],
      ["a member who may not write requests", affaire, { page: "project", materialDraftOnPage: true }, "director", []],
    ];
    for (const [where, context, request, role, expected] of cases) {
      const { tools, instructions } = pageTools(context, request, { role });
      expect({ where, tools: names(tools) }).toEqual({ where, tools: expected });
      const ruled = ["lire_ligne_selectionnee", "revoir_exigences_cctp", "preparer_demande_materiel"].filter((name) => instructions.includes(name));
      expect({ where, ruled }).toEqual({ where, ruled: expected });
    }
  });

  it("reads the line the question carries, in the conversation's estimate only", async () => {
    const estimate = (versionId: string) => ({ kind: "project", projectId: AFFAIRE, screen: { screen: "estimate_editor", versionId } }) as const;
    const own = await run(pageTools(estimate(VERSION), { selectedLineId: LINE }).tools, "lire_ligne_selectionnee");
    expect(own.ok).toBe(true);
    expect(JSON.parse(own.output)).toMatchObject({ id: LINE, designation: "Radiateur fictif" });

    const none = await run(pageTools(estimate(VERSION), { selectedLineId: null }).tools, "lire_ligne_selectionnee");
    expect(JSON.parse(none.output)).toEqual({ erreur: "Sélectionnez une seule ligne dans le devis." });

    const other = await run(pageTools(estimate(OTHER_VERSION), { selectedLineId: LINE }).tools, "lire_ligne_selectionnee");
    expect(JSON.parse(other.output)).toEqual({ erreur: "Ce devis n’appartient pas à l’affaire de cette conversation." });
  });

  it("shows the CCTP review it read, and refuses another affaire's estimate before reading it", async () => {
    const publish = vi.fn();
    const estimate = (versionId: string) => ({ kind: "project", projectId: AFFAIRE, screen: { screen: "estimate_editor", versionId } }) as const;
    const read = await run(pageTools(estimate(VERSION), {}, { publish }).tools, "revoir_exigences_cctp", { ouvrirPremiere: true });
    expect(JSON.parse(read.output)).toEqual(report);
    expect(publish).toHaveBeenCalledExactlyOnceWith({
      type: "workflow", id: expect.any(String), workflow: { kind: "cctp", versionId: VERSION, report, openFirst: true },
    });

    publish.mockClear();
    const { tools, requests } = pageTools(estimate(OTHER_VERSION), {}, { publish });
    const refused = await run(tools, "revoir_exigences_cctp");
    expect(JSON.parse(refused.output)).toEqual({ erreur: "Ce devis n’appartient pas à l’affaire de cette conversation." });
    expect(publish).not.toHaveBeenCalled();
    expect(requests.map(({ table }) => table)).not.toContain("rpc/read_assistant_cctp_requirements_to_arbitrate");
  });

  it("publishes one material draft per answer, with the member's question as its source, after checking the right to write", async () => {
    const publish = vi.fn();
    const question = "Prépare une demande de 12 coudes DN 50.";
    const { tools } = pageTools({ kind: "materials", projectId: AFFAIRE }, { page: "materials", materialDraftOnPage: true }, { publish, question });
    const args = { intention: "nouvelle_demande", productType: "Coude", quantity: 12, dimension: "DN 50", sourceText: "Texte du modèle" };
    const first = await run(tools, "preparer_demande_materiel", args);
    const second = await run(tools, "preparer_demande_materiel", args);
    expect(JSON.parse(first.output).message).toContain("vérifier et confirmer");
    expect(JSON.parse(second.output)).toEqual({ message: "Vérifiez le brouillon de cette demande à l’écran." });
    expect(requireAssistantMaterialAccess).toHaveBeenCalledExactlyOnceWith(AFFAIRE, expect.objectContaining({ userId: USER, tenantId: TENANT }));
    expect(publish).toHaveBeenCalledExactlyOnceWith({ type: "workflow", id: expect.any(String), workflow: {
      kind: "material", projectId: AFFAIRE,
      fields: { productType: "Coude", quantity: 12, unit: null, dimension: "DN 50", neededOn: null, sourceText: question },
    } });
  });

  it("checks that the member who asked is still the active one before each tool", async () => {
    const publish = vi.fn();
    const { tools } = pageTools({ kind: "materials", projectId: AFFAIRE }, { page: "materials", materialDraftOnPage: true }, { publish });
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ userId: OTHER_AFFAIRE, tenantId: TENANT } as never);
    const result = await run(tools, "preparer_demande_materiel", { intention: "nouvelle_demande", productType: "Coude", quantity: 1 });
    expect(JSON.parse(result.output)).toEqual({ erreur: "La session active a changé." });
    expect(requireAssistantMaterialAccess).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });
});
