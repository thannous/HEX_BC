import { beforeEach, expect, it, vi } from "vitest";
import SynthesisPage from "./page";

const read = vi.hoisted(() => ({
  auth: vi.fn(), access: vi.fn(), details: vi.fn(), gate: vi.fn(), history: vi.fn(), unchanged: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  notFound() { throw new Error("404"); },
  redirect(href: string) { throw new Error(href); },
}));
vi.mock("@/lib/estimates/server-context", () => ({ getAuthenticatedContext: read.auth }));
vi.mock("@/lib/estimates/request-version-access", () => ({ readEditorVersionAccess: read.access }));
vi.mock("@/lib/estimates/version-read-server", () => ({ getEstimateVersionDetails: read.details }));
vi.mock("@/lib/estimates/version-lifecycle-server", () => ({ getEstimateSendGating: read.gate }));
vi.mock("@/lib/estimates/version-list-server", () => ({ listEstimateProjectVersions: read.history }));
vi.mock("@/lib/estimates/read-all-items-server", () => ({ assertEstimateVersionUnchanged: read.unchanged }));
vi.mock("@/lib/estimates/estimate-synthesis", () => ({ buildEstimateSynthesis: () => null }));
vi.mock("@/lib/assistant/model", () => ({ isAssistantEnabled: () => false }));
vi.mock("@/components/estimates/EstimateTimeline", () => ({ EstimateTimeline: () => null }));
vi.mock("@/components/estimates/synthese/Synthesis", () => ({ Synthesis: () => null }));

const ID = "7c1e0000-0000-4000-8000-000000000020";
const page = (versionId = ID) => SynthesisPage({ params: Promise.resolve({ versionId }) });
const version = { id: ID, project_id: "p", status: "draft", content_revision: 3, updated_at: "stamp",
  calc_engine_version: 3, version_number: 1, total_ht_cents: 1200, currency: "EUR", exclusions: null };

beforeEach(() => {
  vi.clearAllMocks();
  read.auth.mockResolvedValue({ tenantRole: "engineer", userId: "u", tenantId: "t" });
  read.access.mockResolvedValue({ version });
  read.details.mockResolvedValue({ version, items: [] });
  read.history.mockResolvedValue({ items: [], pagination: {} });
  read.gate.mockResolvedValue({ gating: { draft: true, versionUpdatedAt: "stamp", blockingFlags: [], warningFlags: [] } });
});

it("ne lit rien pour une adresse mal formée", async () => {
  await expect(page("3f2a")).rejects.toThrow("404");
  expect(read.access).not.toHaveBeenCalled();
});

it("réserve les budgets aux personnes autorisées à ouvrir le brouillon", async () => {
  read.auth.mockResolvedValueOnce({ tenantRole: "viewer" });
  await expect(page()).rejects.toThrow("404");
  expect(read.access).not.toHaveBeenCalled();
  read.access.mockRejectedValueOnce(new Error("refus"));
  await expect(page()).rejects.toThrow("404");
  expect(read.details).not.toHaveBeenCalled();
  expect(read.gate).not.toHaveBeenCalled();
});

it("renvoie les versions déjà émises à leur fiche", async () => {
  read.access.mockResolvedValueOnce({ version: { ...version, status: "sent" } });
  await expect(page()).rejects.toThrow(`/dashboard/estimates/${ID}`);
  expect(read.gate).not.toHaveBeenCalled();
});

it("lit les contrôles sans émettre et vérifie la révision", async () => {
  const view = await page();
  expect(read.gate).toHaveBeenCalledWith(ID, { rereadRevision: true });
  expect(read.unchanged).toHaveBeenCalledWith(expect.objectContaining({ version }));
  expect(view.props.checks).toEqual({ blocking: [], warnings: [] });
});

it("écarte un contrôle indisponible ou d’une révision différente", async () => {
  read.access.mockResolvedValueOnce({ version: { ...version, content_revision: 2 } });
  expect((await page()).props.checks).toBeNull();
  read.gate.mockRejectedValueOnce(new Error("indisponible"));
  expect((await page()).props.checks).toBeNull();
});

it("compare les taux à la politique de la version, sans corriger le brouillon", async () => {
  read.details.mockResolvedValueOnce({ version: { ...version, contractor_role: "subcontractor", tax_rate_bp: 0 },
    items: [0, 2000, 1960].map((rate, i) => ({ item_type: "line", pricing_status: "priced",
      title: "Ligne", id: String(i), tax_rate_bp: rate, parent_id: null, position: i })),
    allowed_tax_rates_bp: [2000],
  });
  expect((await page()).props.taxIssues).toEqual([{ id: "2", title: "Ligne", rateBp: 1960 }]);
  expect(read.details).toHaveBeenCalledWith(ID, expect.objectContaining({ includeEditorTaxRates: true }));
});
