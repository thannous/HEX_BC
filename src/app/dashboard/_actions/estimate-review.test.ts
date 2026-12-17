import { beforeEach, expect, it, vi } from "vitest";
import { readBeforeSendReview, readDraftReview } from "./estimate-review";

const mocks = vi.hoisted(() => ({ member: vi.fn(), review: vi.fn(), enabled: vi.fn(() => true) }));
vi.mock("@/lib/estimates/server-context", () => ({ getAuthenticatedContext: mocks.member }));
vi.mock("@/lib/estimates/review/server", () => ({ reviewDraft: mocks.review }));
vi.mock("@/lib/assistant/model", () => ({ isAssistantEnabled: mocks.enabled }));

const owner = { tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-000000000002" };
const input = { projectId: "00000000-0000-4000-8000-000000000003", versionId: "00000000-0000-4000-8000-000000000004",
  token: "2026-12-01T10:00:00.001111Z", query: { theme: "avant_envoi" } };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.member.mockResolvedValue(owner);
  mocks.review.mockResolvedValue({ report: {} });
});

it("la revue du membre reste disponible sans assistant et sans exposer les outils", async () => {
  vi.stubEnv("MERGEONE_WEBMCP", "0");
  mocks.enabled.mockReturnValue(false);
  try {
    expect(await readBeforeSendReview({ ...input, owner })).toHaveProperty("report");
    expect(await readDraftReview(input)).toHaveProperty("erreur");
    expect(mocks.review).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ memberReview: true }));
  } finally {
    vi.unstubAllEnvs();
  }
});

it.each(["tenantId", "userId"])("refuse la réutilisation de la revue après un changement de session (%s)", async key => {
  mocks.member.mockResolvedValue({ ...owner, [key]: input.projectId });
  expect(await readBeforeSendReview({ ...input, owner })).toHaveProperty("erreur", "La session active a changé. Actualisez la page.");
  expect(mocks.review).not.toHaveBeenCalled();
});
it("sépare la lecture de l’écran du contrat public, même pour le même membre", async () => {
  for (const result of [await readBeforeSendReview(input), await readDraftReview({ ...input, owner }),
    await readBeforeSendReview({ ...input, owner, query: { theme: "detail" } }), await readDraftReview({ ...input, memberReview: true })])
    expect(result).toHaveProperty("erreur");
  expect(mocks.review).not.toHaveBeenCalled();
  await readBeforeSendReview({ ...input, owner });
  expect(mocks.review).toHaveBeenLastCalledWith(owner, expect.objectContaining({ memberReview: true }));
  await readDraftReview(input);
  expect(mocks.review).toHaveBeenLastCalledWith(owner, expect.objectContaining({ memberReview: false }));
});

it("réserve le choix d’un import DPGF à la revue du membre et valide son identifiant", async () => {
  const dpgfReference = "00000000-0000-4000-8000-000000000057";
  for (const result of [await readDraftReview({ ...input, dpgfReference }),
    await readDraftReview({ ...input, query: { ...input.query, dpgfReference } }),
    await readBeforeSendReview({ ...input, owner, dpgfReference: "invalide" })]) expect(result).toHaveProperty("erreur");
  expect(mocks.review).not.toHaveBeenCalled();
  await readBeforeSendReview({ ...input, owner, dpgfReference });
  expect(mocks.review).toHaveBeenCalledExactlyOnceWith(owner, expect.objectContaining({ memberReview: true, dpgfReference }));
  await readBeforeSendReview({ ...input, owner, dpgfReference: "document:" + dpgfReference });
  expect(mocks.review).toHaveBeenLastCalledWith(owner, expect.objectContaining({ dpgfReference: "document:" + dpgfReference }));
});
