import { expect, it, vi } from "vitest";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import { savePipeTrace } from "./pipe-trace-server";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({
  getAuthenticatedTakeoffContext: vi.fn(),
  getTakeoffJobDetailByIdOrThrow: vi.fn(),
}));
vi.mock("@/lib/takeoff/vectors/read-server", () => ({
  getTakeoffVectorReading: () => {
    throw new Error("The new scale cannot validate the original proposal");
  },
}));

it("recovers a lost verification response before trying to measure the changed sheet again", async () => {
  const id = (n: number) => `f1000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
  const [tenantId, userId, jobId, pageId, itemId, intent] = [1, 2, 3, 4, 5, 6].map(id);
  const proof = {
    source_sha256: "a".repeat(64),
    revision: "b".repeat(64),
    seed_id: "departure",
    choices: {},
    reason: "Piquage contrôlé",
  };
  const receipt = {
    ...proof,
    id: id(7),
    page_id: pageId,
    plan_file_id: id(8),
    source_page: 1,
    source_name: "Réseau fictif",
    source_index: "A",
    created_by: userId,
    created_at: "2026-01-01T10:00:00Z",
    scale: { status: "verified", denominator: 100 },
    network: "EF",
    length_m: 2,
    segments: [
      { id: "departure", itemId, segmentIndex: 0, segment_m: [0, 0, 2, 0], network: "EF", material: null, dn: null },
    ],
  };
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({
    tenantId,
    userId,
    tenantRole: "engineer",
    supabase: {},
  } as never);
  const rpc = vi.fn(async (name, args) => {
    expect(name).toBe("save_takeoff_pipe_trace");
    expect(args).toEqual({
      p_tenant: tenantId,
      p_job: jobId,
      p_page: pageId,
      p_actor: userId,
      p_intent: intent,
      p_proof: proof,
    });
    return { data: receipt, error: null };
  });
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
  await expect(savePipeTrace(jobId, pageId, { ...proof, intent, reason: "  Piquage contrôlé  " })).resolves.toEqual({
    receipt,
  });
  expect(getTakeoffJobDetailByIdOrThrow).toHaveBeenCalledWith({ supabase: {}, tenantId, jobId });
  expect(rpc).toHaveBeenCalledTimes(1);
});
