import { beforeEach, describe, expect, it, vi } from "vitest";

import { conflict, forbidden, internalError } from "@/lib/http/api-error";

const server = vi.hoisted(() => ({
  exportReview: vi.fn(), createPlanSet: vi.fn(), upsertPreference: vi.fn(), database: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/affaires/register-read-server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/affaires/register-read-server")>()),
  fetchAffaireRegisterReviewExport: server.exportReview,
}));
vi.mock("@/lib/takeoff/plans", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/takeoff/plans")>()), createPlanSet: server.createPlanSet,
}));
vi.mock("@/lib/cockpit/preferences", () => ({ upsertCockpitCommandPreference: server.upsertPreference }));
vi.mock("@/lib/cockpit/history", () => ({ recordCockpitCommand: vi.fn() }));
vi.mock("@/lib/auth/server", () => ({ getUserContext: async () => ({ tenantId: "t", profile: { id: "u" } }) }));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({ from: () => ({ upsert: server.database }) }),
}));

import { createPlanSetAction } from "@/app/dashboard/affaires/[projectId]/plans/_actions/plan-sets";
import { updateCockpitCommandPreferenceAction } from "./cockpit";
import { toggleAffaireFavoriteAction } from "./favorites";
import { fetchAffaireRegisterReviewExportAction } from "./register";

const projectId = "44444444-4444-4444-8444-444444444444";

beforeEach(() => vi.clearAllMocks());

describe("what an action answers when it cannot do its work", () => {
  it.each([
    ["the register's export", server.exportReview, () => fetchAffaireRegisterReviewExportAction({ projectId }),
      forbidden("Accès refusé à ce registre affaire.")],
    ["a new plan set", server.createPlanSet, () => createPlanSetAction({ project_id: projectId, name: "Plans" }),
      conflict("Conflit de données.")],
  ] as const)("%s: a refusal with its French text, a failure thrown", async (_name, work, run, refusal) => {
    work.mockRejectedValueOnce(refusal);
    await expect(run()).resolves.toEqual({ ok: false, message: refusal.message });
    for (const failure of [new Error("connection reset"), internalError("Lecture impossible.")]) {
      work.mockRejectedValueOnce(failure);
      await expect(run()).rejects.toBe(failure);
    }
    work.mockResolvedValueOnce({ id: "done" });
    await expect(run()).resolves.toEqual({ id: "done" });
  });

  it("a favourite and a cockpit preference have no refusal: their failures are thrown", async () => {
    server.database.mockResolvedValueOnce({ error: { message: "connection reset" } });
    await expect(toggleAffaireFavoriteAction({ projectId, isFavorite: true })).rejects.toThrow();
    server.upsertPreference.mockRejectedValueOnce(new Error("connection reset"));
    await expect(updateCockpitCommandPreferenceAction({ projectId, actionId: "a", isHidden: true, isPinned: false })).rejects.toThrow();
  });
});
