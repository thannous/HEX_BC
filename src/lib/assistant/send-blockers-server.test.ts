import { beforeEach, describe, expect, it, vi } from "vitest";

const member = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/lib/estimates/server-context", async (importOriginal) => ({
  ...await importOriginal<object>(), getAuthenticatedContext: vi.fn(async () => member.current),
}));
vi.mock("@/lib/feature-flags", () => ({
  getFeatureFlagValueForTenant: vi.fn(),
  getStalePriceDaysForTenant: vi.fn(),
}));
vi.mock("@/lib/affaires/register-gate-server", () => ({
  fetchAffaireRegisterGateSummary: vi.fn(),
}));
vi.mock("@/lib/estimates/rule-evaluation-server", () => ({ evaluateRules: vi.fn() }));

import { AssistantToolError } from "@/lib/assistant/loop";
import { buildAssistantTools } from "@/lib/assistant/tools";
import { fetchAffaireRegisterGateSummary } from "@/lib/affaires/register-gate-server";
import { evaluateRules } from "@/lib/estimates/rule-evaluation-server";
import { getFeatureFlagValueForTenant, getStalePriceDaysForTenant } from "@/lib/feature-flags";
import { createInMemoryRestApi } from "@/test/in-memory-rest-api";
import type { AuthenticatedContext } from "@/lib/estimates/server-context";

import { SEND_BLOCKERS_REFUSED } from "./send-blockers-server";

const tenantId = "tenant-1";
const ownerId = "owner-1";
const versionId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const lineA = "33333333-3333-4333-8333-333333333331";
const lineB = "33333333-3333-4333-8333-333333333332";
const otherVersionLine = "33333333-3333-4333-8333-333333333339";

type Row = Record<string, unknown>;
function version(status = "draft", project = projectId): Row {
  return {
    id: versionId, tenant_id: tenantId, project_id: project, status, calc_engine_version: 1, margin_mode: "global", margin_multiplier: 1,
    estimate_projects: { id: project, tenant_id: tenantId, user_id: ownerId, is_archived: false, notes: null },
  };
}
const sectionA = "55555555-5555-4555-8555-555555555551";
const sectionB = "55555555-5555-4555-8555-555555555552";
// In the grid, the second section comes first: line B before line A, whereas the control sorts their identifiers.
const unpriced = { item_type: "line", line_nature: "supply_only", quantity: 1, unit_price_ht_cents: 0, offer_choice: null };
const items: Row[] = [
  { id: sectionA, tenant_id: tenantId, version_id: versionId, item_type: "section", parent_id: null, position: 2, title: "Lot 2" },
  { id: sectionB, tenant_id: tenantId, version_id: versionId, item_type: "section", parent_id: null, position: 1, title: "Lot 1" },
  { ...unpriced, id: lineA, tenant_id: tenantId, version_id: versionId, parent_id: sectionA, position: 1, title: "Tube cuivre" },
  { ...unpriced, id: lineB, tenant_id: tenantId, version_id: versionId, parent_id: sectionB, position: 1, title: "Vanne à sphère" },
  { ...unpriced, id: otherVersionLine, tenant_id: tenantId, version_id: "another-version", parent_id: null, position: 0, title: "Ligne d’un autre devis" },
  { ...unpriced, id: "priced", tenant_id: tenantId, version_id: versionId, parent_id: null, position: 999, title: "Tube PVC", unit_price_ht_cents: 10000 },
  // Cross the RPC's 1,000-row boundary without adding other flagged lines.
  ...Array.from({ length: 996 }, (_, index) => ({
    id: `section-${index}`, tenant_id: tenantId, version_id: versionId,
    item_type: "section", parent_id: null, position: index + 3, title: `Lot ${index + 3}`,
  })),
];
const ITEMS_RPC = "rpc/read_estimate_version_items";

function signIn(role: string, userId = ownerId, rows: Row[] = [version()]) {
  const api = createInMemoryRestApi({
    estimate_versions: rows, estimate_projects: [version().estimate_projects as Row], [ITEMS_RPC]: items,
  }, {
    [ITEMS_RPC]: (url, source) => source.filter((row) =>
      row.tenant_id === url.searchParams.get("p_tenant_id") &&
      row.version_id === url.searchParams.get("p_version_id")),
    estimate_items: () => { throw new Error("estimate_items must be read through the RPC"); },
  });
  member.current = { supabase: api.client, tenantId, userId, tenantRole: role };
  return api;
}

function tool() {
  const found = buildAssistantTools({ context: {} as AuthenticatedContext, projectId }).find(({ name }) => name === "lire_blocages_envoi");
  if (!found) throw new Error("lire_blocages_envoi is missing");
  return found;
}
const run = () => tool().run({ versionId }, new AbortController().signal);

describe("lire_blocages_envoi", () => {
  beforeEach(() => {
    vi.mocked(getFeatureFlagValueForTenant).mockResolvedValue(null);
    vi.mocked(getStalePriceDaysForTenant).mockResolvedValue(30);
    vi.mocked(fetchAffaireRegisterGateSummary).mockResolvedValue({
      openQuestionsCount: 0, criticalOpenEntries: [], nonCriticalOpenEntries: [],
      clarifyWithClientEntries: [], openAssumptionEntries: [], openMissingPieceEntries: [],
    });
    vi.mocked(evaluateRules).mockResolvedValue({
      violations: [], blockingViolations: [], warningViolations: [], unavailableSignals: [],
    });
  });

  it.each([null, 1000])("reads each page once and names the version’s lines in order (fixed discount: %s)", async (discount) => {
    const database = signIn("engineer", ownerId, [{
      ...version(), discount_amount_cents: discount, total_ht_cents: 10000 - (discount ?? 0),
      updated_at: "2026-12-01T13:00:00.000Z", content_revision: 1, discount_mode: "simple",
    }]);
    await expect(run()).resolves.toEqual({
      brouillon: true, controle_le: expect.any(String), envoi_possible: false, avertissements: [],
      bloquants: [
        { libelle: "Prix manquant", description: "Le prix unitaire de fourniture est absent ou égal à 0.", nombre: 2, forcage: "Peut être forcé par un administrateur",
          porte_sur: "lignes du devis", autres_lignes: 0,
          lignes: [`[[ligne:${versionId}/${lineB}|Vanne à sphère]]`, `[[ligne:${versionId}/${lineA}|Tube cuivre]]`] },
        { libelle: "PDF absent", description: "Aucun document PDF n'est généré pour cette version. Lancez une génération avant l'envoi.", nombre: 1, forcage: "Peut être forcé par un administrateur", porte_sur: "devis entier" },
      ],
    });
    expect(database.requests.filter(({ table }) => table === ITEMS_RPC).map(({ url, method }) => ({
      method,
      tenant: url.searchParams.get("p_tenant_id"),
      version: url.searchParams.get("p_version_id"),
      offset: url.searchParams.get("offset"),
      limit: url.searchParams.get("limit"),
    }))).toEqual(["0", "1000"].map((offset) => ({
      method: "GET", tenant: tenantId, version: versionId, offset, limit: "1000",
    })));
  });

  it("lets an estimate leave with an open version zero draft, and leaves the draft as it is", async () => {
    const database = createInMemoryRestApi({
      estimate_versions: [version()], estimate_projects: [version().estimate_projects as Row],
      [ITEMS_RPC]: items.filter(({ id }) => id === "priced"),
      estimate_documents: [{ id: "document-1", tenant_id: tenantId, version_id: versionId }],
      estimate_version_zero_drafts: [{
        id: "draft-1", tenant_id: tenantId, version_id: versionId, status: "ia_a_revoir",
        selected_lots: ["CVC"], summary: {}, created_at: "2026-03-01T09:00:00.000Z", materialized_at: null,
      }],
    }, { [ITEMS_RPC]: (_url, rows) => rows });
    member.current = { supabase: database.client, tenantId, userId: ownerId, tenantRole: "engineer" };
    await expect(run()).resolves.toMatchObject({ brouillon: true, envoi_possible: true, bloquants: [] });
    expect(database.requests.filter(({ table, method }) => table.includes("version_zero") || method !== "GET")).toEqual([]);
  });

  it("refuses a director who does not own the affaire, in one sentence, before any check", async () => {
    const database = signIn("director", "director-1");
    await expect(run()).rejects.toThrow(new AssistantToolError(SEND_BLOCKERS_REFUSED));
    expect(database.requests.map(({ table }) => table)).toEqual(["estimate_versions"]);
  });

  it("refuses an estimate of another affaire than the conversation's", async () => {
    const database = signIn("admin", "admin-1", [version("draft", "44444444-4444-4444-8444-444444444444")]);
    await expect(run()).rejects.toThrow(new AssistantToolError("Ce devis n’appartient pas à l’affaire de cette conversation."));
    expect(database.requests.map(({ table }) => table)).toEqual(["estimate_versions"]);
  });

  it("says an issued estimate is no longer checked, and names no flag", async () => {
    const database = signIn("engineer", ownerId, [version("sent")]);
    await expect(run()).resolves.toEqual({
      brouillon: false, message: "Ce devis n’est plus un brouillon : le contrôle d’envoi ne concerne que les brouillons.",
    });
    expect(database.requests.map(({ table }) => table)).toEqual(["estimate_versions"]);
  });
});
