import { beforeEach, expect, it, vi } from "vitest";

import { getAuthenticatedContext, getEditorVersionAccessOrThrow } from "@/lib/estimates/server-context";
import { PUT } from "./route";

vi.mock("@/lib/estimates/server-context", () => ({
  getAuthenticatedContext: vi.fn(),
  getEditorVersionAccessOrThrow: vi.fn(),
}));

const versionId = "11111111-1111-4111-8111-111111111111";
const revision = "22222222-2222-4222-8222-222222222222";
const scope = "tenant/member/" + versionId;
const recipient = { supplier: "Fictif", deadline: "", date: "", reference: "", articles: [] };
const batch = { created: "v1", lines: [], currency: "EUR", knownPostes: [], recipients: [recipient] };
const work = { choices: {}, whole: [], manual: [], batches: [batch] };
const table = {
  select: vi.fn().mockReturnThis(), match: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
  update: vi.fn().mockReturnThis(), maybeSingle: vi.fn(),
};

function save(supportsPrivateFields?: true, supportsNetPrices?: true, supportsArticleLinks?: true, supportsSentMessages?: true) {
  const request = new Request("http://localhost/api/estimates/" + versionId + "/consultation", {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ scope, work, revision, supportsPrivateFields, supportsNetPrices, supportsArticleLinks, supportsSentMessages }),
  });
  return PUT(request, { params: Promise.resolve({ versionId }) });
}

beforeEach(() => {
  vi.clearAllMocks();
  table.maybeSingle.mockReset();
  vi.mocked(getAuthenticatedContext).mockResolvedValue({
    userId: "member", tenantId: "tenant", tenantRole: "admin", supabase: { from: () => table },
  } as never);
  vi.mocked(getEditorVersionAccessOrThrow).mockResolvedValue({
    project: { id: "project" }, version: { status: "draft", calc_engine_version: 3 },
  } as never);
});

it.each([
  { internalNote: "Note privée" },
  { quoteFiles: [{ name: "Offre.pdf", hash: "a".repeat(64), format: "pdf" }] },
])("refuse de perdre des champs privés depuis un ancien onglet à révision à jour", async fields => {
  const workspace = { ...work, batches: [{ ...batch, recipients: [{ ...recipient, ...fields }] }] };
  table.maybeSingle.mockResolvedValueOnce({ data: { workspace } });
  expect((await save()).status).toBe(409);
  expect(table.match).toHaveBeenCalledWith({ tenant_id: "tenant", user_id: "member", project_id: "project", version_id: versionId });
  expect(table.eq).toHaveBeenCalledWith("revision", revision);
  expect(table.update).not.toHaveBeenCalled();
});

it("laisse un ancien onglet modifier un brouillon sans données privées avec contrôle de révision", async () => {
  table.maybeSingle.mockResolvedValueOnce({ data: { workspace: work } }).mockResolvedValueOnce({ data: { revision } });
  expect((await save()).status).toBe(200);
  expect(table.eq).toHaveBeenCalledTimes(2);
  expect(table.update).toHaveBeenCalledWith({ workspace: work });
});

it("protège les conditions contre les anciens clients qui connaissent seulement les notes privées", async () => {
  const workspace = { ...work, batches: [{ ...batch, recipients: [{ ...recipient, transport: "included" }] }] };
  table.maybeSingle.mockResolvedValueOnce({ data: { workspace } });
  expect((await save(true)).status).toBe(409);
  expect(table.update).not.toHaveBeenCalled();
});

it("conserve le contrôle de révision sans lecture supplémentaire pour le client actuel", async () => {
  table.maybeSingle.mockResolvedValueOnce({ data: null });
  expect((await save(true, true, true, true)).status).toBe(409);
  expect(table.eq).toHaveBeenCalledExactlyOnceWith("revision", revision);
  expect(table.update).toHaveBeenCalledWith({ workspace: work });
});

it("protège le lien article quand un ancien onglet enregistre une copie incomplète", async () => {
  const manual = [{ key: "a", title: "Coude", lot: "", unit: "u", quantity: 1, catalogue: { id: versionId, reference: "C1" } }];
  table.maybeSingle.mockResolvedValueOnce({ data: { workspace: { ...work, manual } } });
  expect((await save(true, true)).status).toBe(409);
  expect(table.update).not.toHaveBeenCalled();
});

it("protège le texte envoyé avec un modèle personnel quand un ancien onglet enregistre", async () => {
  const workspace = { ...work, batches: [{ ...batch, recipients: [{ ...recipient, requested: true, message: "Bonjour Fictif" }] }] };
  table.maybeSingle.mockResolvedValueOnce({ data: { workspace } });
  expect((await save(true, true, true)).status).toBe(409);
  expect(table.update).not.toHaveBeenCalled();
});
