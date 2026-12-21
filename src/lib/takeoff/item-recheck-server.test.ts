import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONTROL_HOLD } from "./control-hold";
import { checkDurationMs, unconfirmedCharge, type ItemCheck } from "./item-recheck";
import { itemCheckOffer, runItemCheck } from "./item-recheck-server";

const fixture = vi.hoisted(() => ({
  starter: vi.fn(), call: vi.fn(), key: vi.fn(), access: vi.fn(), load: vi.fn(), job: vi.fn(), db: vi.fn(),
  current: vi.fn(), chunk: vi.fn(), payer: vi.fn(),
}));
vi.mock("@/lib/ai/chatgpt-takeoff", () => ({
  assertTakeoffJobStarter: fixture.starter, assertLocalTakeoffResumeReady: vi.fn(),
  resolveLocalTakeoffProvider: async () => ({ call: fixture.call }),
}));
vi.mock("@/lib/ai/api-key-structured-call", () => ({ callApiKeyStructured: fixture.key }));
vi.mock("@/lib/ai/access/openai-api", () => ({ openAiApiKeyAccess: () => ({ state: fixture.access }) }));
vi.mock("@/lib/ai/request-ceilings", () => ({ aiCeiling: () => 400, formatAiCeiling: String }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: () => ({ from: fixture.db }) }));
vi.mock("./payment-mandate-server", () => ({ assertTakeoffPayer: fixture.payer,
  readTakeoffApiMandate: async () => ({ model: "fixture", reasoningEffort: null, maxNanoUsd: 500,
    connectionId: "connection", connectionVersion: 4, hostId: "host" }) }));
vi.mock("./source-loader", () => ({ loadTakeoffSource: fixture.load }));
vi.mock("./automatic-chunk-server", () => ({ automaticChunk: fixture.chunk }));
vi.mock("./processing-job-state", () => ({ getTakeoffJobForProcessing: fixture.job }));
vi.mock("./feature-flags", () => ({ assertTakeoffEnabled: vi.fn() }));
vi.mock("./drawing-reading", () => ({ fragmentViews: () => [], viewInstructions: () => "Vue" }));
vi.mock("./item-list-seal-server", () => ({ automaticSourcesCurrent: fixture.current }));
vi.mock("./prompts", () => ({ estimatorInstruction: () => [], itemReadingPreparation: () => ({}) }));

const userId = "10000000-0000-4000-8000-000000000001";
const file = { kind: "plan_file", plan_file_id: "zone-1" };
const plan = { source: "plan" as const, model: "fixture", ceiling: null };
const key = { ...plan, source: "key" as const, ceiling: 400 };
const scope = { tenantId: "tenant", projectId: "project", jobId: "job", userId, supabase: { from: fixture.db },
  item: { id: "siphon", updated_at: "initial", designation: "Siphon de sol", quantity: 1, unit: "u", source_page: 1,
    metadata: { source_document: file, interrupted_control: "Repère caché" } } } as unknown as Parameters<typeof runItemCheck>[0];
const source = { preparationSnapshot: { preparation: { measurement_method: { kind: "automatic", list_revision: 2 } } },
  sourceDocumentsByPage: [{ ...file, plan_file_id: "zone-2" }, file], sourcePageNumbersByPage: [1, 1] };
function job(source: "personal_api_key" | "chatgpt_plan") {
  return { id: "job", status: "completed", created_by: userId, project_id: "project", level: "C",
    preparation_snapshot: { execution_selection: { source, profileId: "owner", hostId: "host", model: "fixture", reasoningEffort: null } } };
}
const answer = { data: { measure: { quantity: 1, unit: "u" }, evidence: "S1 à droite" } };
let revision: string;
const checks: ItemCheck[] = [];

beforeEach(() => {
  vi.resetAllMocks();
  revision = "initial";
  checks.length = 0;
  fixture.db.mockImplementation((table: string) => {
    expect(table).toBe("takeoff_items");
    const filters: Record<string, string> = {};
    let change: { metadata: { item_check: ItemCheck } } | undefined;
    const builder = {
      update: (value: typeof change) => { change = value; return builder; },
      eq: (name: string, value: string) => { filters[name] = value; return builder; },
      select: () => builder,
      maybeSingle: async () => {
        expect(filters).toMatchObject({ tenant_id: "tenant", job_id: "job", id: "siphon",
          is_excluded: true, exclusion_reason: CONTROL_HOLD });
        if (filters.updated_at !== revision) return { data: null, error: null };
        if (change) {
          expect(Object.keys(change).sort()).toEqual(["metadata", "updated_at"]);
          checks.push(change.metadata.item_check);
          revision = "revision-" + checks.length;
        }
        return { data: { updated_at: revision }, error: null };
      },
    };
    return builder;
  });
  fixture.job.mockResolvedValue(job("chatgpt_plan"));
  fixture.access.mockResolvedValue({ status: "saved", connection: { connectionId: "connection", version: 4 } });
  fixture.current.mockResolvedValue(true);
  fixture.load.mockResolvedValue(source);
  fixture.chunk.mockResolvedValue({ views: ["implantation"], instructions: "Feuille sélectionnée", bytes: Buffer.from("p2") });
  fixture.call.mockImplementation(async options => { await options.beforeSend(); return answer; });
  fixture.key.mockImplementation(async (_, options) => { await options.beforeSend(); return answer; });
});
afterEach(() => { vi.useRealTimers(); });

describe("runItemCheck", () => {
  it("ne confirme pas à la relance un relevé fondé sur la seule échelle du détail", async () => {
    const pipe = { ...scope, item: { ...scope.item, designation: "Tube", unit: "m" } };
    fixture.chunk.mockResolvedValue({ views: ["combined"], instructions: "Vues complémentaires", bytes: Buffer.from("p2") });
    fixture.call.mockImplementation(async options => {
      await options.beforeSend();
      return { data: { measure: { quantity: 1, unit: "m" }, evidence: "Mesuré au 1:2" } };
    });
    await expect(runItemCheck(pipe, "initial", plan)).resolves.toBe("uncertain");
    expect(checks[1].evidence).toContain("Échelle non vérifiée");
    expect(checks[1].quantity).toBeUndefined();
  });

  it("claims once across two tabs and checks only the retained page, without writing any quantity or decision", async () => {
    const results = await Promise.allSettled([runItemCheck(scope, "initial", plan), runItemCheck(scope, "initial", plan)]);
    expect(results.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(fixture.call).toHaveBeenCalledTimes(1);
    expect(fixture.chunk).toHaveBeenCalledWith(source, { index: 0, startPage: 2, endPage: 2 }, []);
    expect(fixture.call.mock.calls[0][0].files).toEqual([{ mimeType: "application/pdf", data: "cDI=" }]);
    expect(checks.map(check => check.state)).toEqual(["running", "matched"]);
    expect(fixture.key).not.toHaveBeenCalled();
  });

  it("uses the same payer, version and stricter cap, never a fallback provider", async () => {
    fixture.job.mockResolvedValue(job("personal_api_key"));
    expect(await itemCheckOffer(scope)).toMatchObject(key);
    expect(fixture.key).not.toHaveBeenCalled();
    await expect(runItemCheck(scope, "initial", plan)).rejects.toThrow();
    await expect(runItemCheck(scope, "initial", { ...key, ceiling: 500 })).rejects.toThrow();
    fixture.access.mockResolvedValueOnce({ status: "saved", connection: { connectionId: "connection", version: 5 } });
    await expect(runItemCheck(scope, "initial", key)).rejects.toThrow();
    expect(checks).toEqual([]);
    await expect(runItemCheck(scope, "initial", key)).resolves.toBe("matched");
    expect(fixture.key).toHaveBeenCalledExactlyOnceWith({ tenantId: "tenant", userId }, expect.objectContaining({
      preferences: { model: "fixture", reasoningEffort: null }, ceilingNanoUsd: 400, connection: { id: "connection", version: 4 },
    }));
    expect(fixture.call).not.toHaveBeenCalled();
  });

  it("never sends after a slow PDF has consumed the lease", async () => {
    vi.useFakeTimers();
    fixture.load.mockImplementation(async () => { vi.advanceTimersByTime(checkDurationMs); return source; });
    await expect(runItemCheck(scope, "initial", plan)).resolves.toBe("failed");
    expect(fixture.call).not.toHaveBeenCalled();
    expect(checks[1].evidence).toContain("Aucun contrôle envoyé");
  });

  it("refuses a stale revision, a different payer or a replaced page", async () => {
    await expect(runItemCheck(scope, "older", plan)).rejects.toThrow();
    fixture.starter.mockImplementationOnce(() => { throw Error("owner"); });
    await expect(runItemCheck(scope, "initial", plan)).rejects.toThrow("owner");
    expect(checks).toEqual([]);
    fixture.load.mockResolvedValue({ ...source, sourcePageNumbersByPage: [1, 2] });
    await expect(runItemCheck(scope, "initial", plan)).resolves.toBe("failed");
    expect(fixture.call).not.toHaveBeenCalled();
  });

  it("distinguishes an uncertain charge after dispatch and never automatically retries", async () => {
    fixture.job.mockResolvedValue(job("personal_api_key"));
    fixture.key.mockImplementation(async (_, options) => { await options.beforeSend(); throw Error("timeout"); });
    await expect(runItemCheck(scope, "initial", key)).resolves.toBe("failed");
    expect(fixture.key).toHaveBeenCalledTimes(1);
    expect(checks[1].evidence).toBe(unconfirmedCharge);
  });

  it("keeps a human decision posted before a late answer", async () => {
    fixture.call.mockImplementation(async options => { await options.beforeSend(); revision = "human"; return answer; });
    await expect(runItemCheck(scope, "initial", plan)).rejects.toThrow();
    expect(revision).toBe("human");
    expect(checks).toHaveLength(1);
  });
});
