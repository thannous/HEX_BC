import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/takeoff/rules/recompute-server", () => ({ isTakeoffRulesEnabled: vi.fn(() => false), recomputeTakeoffRulesQuietly: vi.fn() }));
vi.mock("@/lib/takeoff/arrival-selection-server", () => ({ applyTakeoffArrivalSelection: vi.fn() }));

import { applyTakeoffArrivalSelection } from "@/lib/takeoff/arrival-selection-server";
import { createSupabaseFake } from "@/lib/takeoff/metre-m3.test-utils";
import { finalizeTakeoffResult } from "@/lib/takeoff/result-finalization";
import { isTakeoffRulesEnabled, recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import type { VectorPageOutcome } from "@/lib/takeoff/vectors/worker-server";

// The questions of a reading's sheets follow its publication and precede what is computed from it: whoever sees the job
// completed finds them soon after, and a failure to write them costs neither the reading nor its rules. The lines selected at
// arrival come first of all: they are asked once, right after the publication, and a worker stopped meanwhile never asks again.

const id = (n: number) => `c3000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const [TENANT, JOB, RESULT, PLAN, PROJECT] = [1, 2, 3, 4, 5].map(id);
const questions = { version: 1 as const, list: { pens: [], questions: [], aside: [], counted: {}, read: {}, left_out: 0 }, strokes: {} };
const outcome: VectorPageOutcome = { document: { kind: "plan_file", plan_file_id: PLAN }, fileName: "Plan RDC.pdf", page: 1,
  record: { scale: { status: "verified" }, mode: "vector", to_review: 1 } as never, items: [], error: null, questions };

async function finalize(level: "A" | "C", published: unknown, page: () => { data: unknown; error: unknown }, vector: VectorPageOutcome = outcome) {
  const order: string[] = [];
  vi.mocked(applyTakeoffArrivalSelection).mockImplementation(async () => { order.push("arrival"); return undefined as never; });
  vi.mocked(recomputeTakeoffRulesQuietly).mockImplementation(async () => { order.push("rules"); return undefined as never; });
  const fake = createSupabaseFake({
    rpc: { finalize_local_takeoff_result: () => { order.push("published"); return { data: published, error: null }; } },
    tables: { takeoff_vector_pages: () => { order.push("questions"); return page(); },
      takeoff_jobs: () => ({ data: { status: "canceled" }, error: null }) },
  });
  const done = finalizeTakeoffResult({ supabase: fake.client as never,
    job: { id: JOB, tenant_id: TENANT, project_id: PROJECT, estimate_version_id: null, processing_lease_token: id(6), preparation_snapshot: null } as never,
    exchange: { warnings: [], items: [] } as never, itemsForInsert: [], tokenCount: 0, costCents: 0, durationMs: 1, totalDurationMs: 1,
    completedAt: new Date("2026-12-23T09:00:00Z"), model: "controlled", promptVersion: "v", providerMeta: {}, level: level as never, vector: [vector] });
  return { done, order, fake };
}

beforeEach(() => { vi.clearAllMocks(); });

describe("finalizeTakeoffResult", () => {
  it("writes the questions of the sheets once the reading is published, before its rules", async () => {
    const { done, order, fake } = await finalize("C", RESULT, () => ({ data: [{ id: id(9) }], error: null }));
    await expect(done).resolves.toMatchObject({ resultId: RESULT });
    expect(order).toEqual(["published", "questions", "rules"]);
    expect(fake.queries[0]).toMatchObject({ operation: "update", payload: { questions } });
  });

  it("selects the lines that arrive ready before it writes the questions", async () => {
    vi.mocked(isTakeoffRulesEnabled).mockReturnValue(true);
    const ready = { ...outcome, record: { location: null, mode: "layers", to_review: 0, scale: { status: "verified" }, labels: { incomplete: 0 } } as never, items: [{ doubts: [],
      item: { designation: "ECS cuivre DN 16", quantity: 17, unit: "ml", confidence: 0.9, evidence: "Lecture vectorielle", category: "réseau (lecture vectorielle)" },
      geometry: { kind: "network", network: "ECS", material: "cuivre", dn: 16, segments_m: [[0, 0, 17, 0]], groups: [], length_m: 17 } } as never] };
    const { done, order } = await finalize("C", RESULT, () => ({ data: [{ id: id(9) }], error: null }), ready);
    await done;
    vi.mocked(isTakeoffRulesEnabled).mockReturnValue(false);
    expect(order).toEqual(["published", "arrival", "questions", "rules"]);
  });

  it("keeps the reading, and computes its rules, when its questions cannot be written", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { done, order } = await finalize("C", RESULT, () => { throw new Error("fetch failed"); });
    await expect(done).resolves.toMatchObject({ resultId: RESULT });
    expect(order.at(-1)).toBe("rules");
    expect(logged).toHaveBeenCalledWith("takeoff.vector.questions_unsaved", expect.objectContaining({ job_id: JOB, pages: [{ plan_file_id: PLAN, page: 1 }] }));
    logged.mockRestore();
  });

  it("writes no question for a reading the job no longer takes", async () => {
    const { done, order } = await finalize("C", null, () => ({ data: [], error: null }));
    await expect(done).rejects.toMatchObject({ status: 409 });
    expect(order).toEqual(["published"]);
  });
});
