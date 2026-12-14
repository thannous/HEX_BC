import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("./job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn() }));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("./item-table-server", () => ({ readAffaireItemLine: vi.fn() }));
vi.mock("./preparation-repository", () => ({ readPreparationRecord: vi.fn() }));
vi.mock("./rules/plan-revisions-server", () => ({ readPlanRevisionSelection: vi.fn() }));
vi.mock("./count-marks-server", () => ({ readCountMarkSummariesForAccess: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("./vectors/read-server", () => ({ readAttestedTakeoffPlan: vi.fn() }));
vi.mock("./symbol-thread-server", () => ({
  takeSymbolSearchThread: vi.fn(), openSymbolReader: vi.fn(), symbolSearchBusy: vi.fn(() => new Error("occupé")),
}));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { searchCountSymbols } from "./count-marks-symbol-server";
import { readAffaireItemLine } from "./item-table-server";
import { getAuthenticatedTakeoffContext } from "./job-read-server";
import { createSupabaseFake, M3_PLAN_SET_ID, M3_PROJECT_ID, M3_TENANT_ID } from "./metre-m3.test-utils";
import { createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot, takeoffPreparationSourceSchema } from "./preparation";
import { readPreparationRecord } from "./preparation-repository";
import { readPlanRevisionSelection } from "./rules/plan-revisions-server";
import { openSymbolReader, takeSymbolSearchThread } from "./symbol-thread-server";
import { readAttestedTakeoffPlan } from "./vectors/read-server";

// The search across sheets once the member leaves (review of 2026-12-09): the last plan's current copy, checked while
// they leave, ended the loop without asking the abort again, and the search was saved. Two fictional plans of one poste.

const USER = "11111111-1111-4111-8111-111111111111";
const ITEM = "22222222-2222-4222-8222-222222222222";
const plans = ["a", "b"].map((letter, index) => ({
  answerId: `a${index}000000-0000-4000-8000-000000000001`, jobId: `f${index}000000-0000-4000-8000-000000000001`,
  fileId: `c${index}000000-0000-4000-8000-000000000001`, sha256: letter.repeat(64), name: `Plan fictif ${letter.toUpperCase()}`,
}));
const geometry = { version: 1, view_box: [0, 0, 100, 100], rotation: 0, user_unit: 1, width: 100, height: 100,
  plan_file_id: null, plan_generation: null };

function snapshot(plan: typeof plans[number]) {
  const preparation = createEmptyTakeoffPreparation();
  preparation.objective = "extract_quantities";
  preparation.objective_confirmed = true;
  preparation.scope.inclusions = ["Plan fictif"];
  preparation.scope.confirmed = true;
  preparation.conventions.unit = "u";
  preparation.conventions.confirmed = true;
  preparation.destination.confirmed = true;
  preparation.sources = [takeoffPreparationSourceSchema.parse({
    document_id: plan.fileId, document_name: plan.name, kind: "plan", revision: "A", source_version: "fixture", pages: [],
    active: true, confirmed: true, plan_set_id: M3_PLAN_SET_ID, file_path: `plans/${plan.fileId}.pdf`, content_hash: plan.sha256,
  })];
  return createTakeoffPreparationSnapshot({ preparation, confirmedBy: USER, confirmedAt: "2026-12-01T00:00:00.000Z", revision: 1 });
}

let copyCheck: { promise: Promise<unknown>; resolve: (value: unknown) => void };
let lastCopyAsked: boolean;
let sourcePages: number[];
type Saved = { data: null; error: { message: string } };
let save: ReturnType<typeof vi.fn<(args: unknown) => Saved>>;
let order: string[];
const frames = vi.fn(async (_op: string, args: { pages: number[] }) => args.pages.map((page) => ({ page, geometry })));
const close = vi.fn(async () => { order.push("close"); });
const release = vi.fn(() => { order.push("release"); });

beforeEach(() => {
  vi.clearAllMocks();
  order = [];
  lastCopyAsked = false;
  sourcePages = [1];
  copyCheck = Promise.withResolvers();
  const session = createSupabaseFake({
    tables: {
      takeoff_item_answers: () => ({ data: plans.map((plan) => ({ id: plan.answerId, job_id: plan.jobId, plan_logical_id: plan.fileId,
        plan_file_id: plan.fileId, plan_generation: null, plan_content_sha256: plan.sha256, searched_pages: plan === plans[0] ? sourcePages : [1], unreadable_pages: [] })),
      error: null }),
      takeoff_jobs: () => ({ data: plans.map((plan) => ({ id: plan.jobId, status: "completed", preparation_snapshot: snapshot(plan) })),
        error: null }),
    },
    // The example's plan is current; the last plan's check is the one under way when the member leaves.
    rpc: { read_takeoff_plan_location_source: (args) => {
      if ((args as { p_plan_file_id: string }).p_plan_file_id === plans[0].fileId) return { data: [{ current_copy: true }], error: null };
      lastCopyAsked = true;
      return copyCheck.promise as never;
    } },
  });
  save = vi.fn<(args: unknown) => Saved>(() => ({ data: null, error: { message: "Enregistrement simulé refusé." } }));
  const service = createSupabaseFake({ rpc: { read_takeoff_symbol_scope_stamp: () => ({ data: "stamp", error: null }),
    save_takeoff_symbol_search: save } });
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ supabase: session.client, tenantId: M3_TENANT_ID, userId: USER } as never);
  vi.mocked(requireAffaireAccess).mockResolvedValue({ context: { supabase: session.client, tenantId: M3_TENANT_ID },
    project: { id: M3_PROJECT_ID } } as never);
  vi.mocked(readAffaireItemLine).mockResolvedValue({ canReview: true, line: { expectedUnit: "u", label: "Lavabo fictif",
    readings: plans.map((plan) => ({ answer: { answerId: plan.answerId, jobId: plan.jobId }, planName: plan.name, sent: false })) },
  } as never);
  vi.mocked(readPreparationRecord).mockResolvedValue(null);
  vi.mocked(readPlanRevisionSelection).mockResolvedValue((() => []) as never);
  vi.mocked(readAttestedTakeoffPlan).mockResolvedValue(new Uint8Array([37, 80, 68, 70]).buffer);
  const thread = { call: frames };
  vi.mocked(takeSymbolSearchThread).mockReturnValue({ thread, release } as never);
  vi.mocked(openSymbolReader).mockResolvedValue({ search: vi.fn(async () => ({ status: "vector", marks: [] })), close } as never);
});

const command = () => ({ itemId: ITEM, intentKey: "33333333-3333-4333-8333-333333333333",
  example: { answerId: plans[0].answerId, page: 1, box: { x0: 0.1, y0: 0.1, x1: 0.2, y1: 0.2 } }, exclusions: [] });

describe("a symbol search's source document", () => {
  it.each([false, true])("reuses the source reader only for several selected source pages (%s)", async multiple => {
    sourcePages = multiple ? [1, 2] : [1];
    copyCheck.resolve({ data: [{ current_copy: true }], error: null });
    await expect(searchCountSymbols(M3_PROJECT_ID, command(), new AbortController().signal)).rejects.toThrow();
    expect(vi.mocked(openSymbolReader).mock.calls[0]?.[1]).toMatchObject({ multiplePages: multiple });
    // A one-page source already has its geometry. A separate plan always needs its own frames.
    expect(frames.mock.calls.map(([, args]) => args.pages)).toEqual(multiple ? [[1], [1, 2], [1]] : [[1], [1]]);
    expect(save).toHaveBeenCalledOnce();
    expect(order.slice(0, 2)).toEqual(["close", "release"]);
  });
});

describe("a symbol search the member leaves", () => {
  it("saves nothing when they leave while the last plan's current copy is checked", async () => {
    const controller = new AbortController();
    const closing = Promise.withResolvers<void>();
    close.mockImplementationOnce(async () => { await closing.promise; order.push("closed"); });
    const search = searchCountSymbols(M3_PROJECT_ID, command(), controller.signal);
    const interrupted = expect(search).rejects.toMatchObject({ status: 409, message: "La recherche de symboles a été interrompue." });
    // The last plan's check is under way: the member leaves, and the check finds the copy unresolved.
    await vi.waitFor(() => expect(lastCopyAsked).toBe(true));
    controller.abort();
    copyCheck.resolve({ data: [{ current_copy: false }], error: null });
    try {
      await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
      expect(release).not.toHaveBeenCalled();
    } finally {
      closing.resolve();
      await interrupted;
    }
    expect(save).not.toHaveBeenCalled();
    expect(order).toEqual(["closed", "release"]);
  });

  it("hands the plans' downloads the request's abort", async () => {
    const controller = new AbortController();
    copyCheck.resolve({ data: [{ current_copy: true }], error: null });
    await searchCountSymbols(M3_PROJECT_ID, command(), controller.signal).catch(() => undefined);
    expect(vi.mocked(readAttestedTakeoffPlan).mock.calls.map((call) => call[2])).toEqual([controller.signal, controller.signal]);
  });

  it("closes the reader before its thread is another search's, then saves", async () => {
    copyCheck.resolve({ data: [{ current_copy: true }], error: null });
    await expect(searchCountSymbols(M3_PROJECT_ID, command(), new AbortController().signal)).rejects.toThrow();
    expect(save).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(order.slice(0, 2)).toEqual(["close", "release"]);
  });
});

describe("a symbol search out of time", () => {
  it("says so when its deadline stops the example's page read, not that the page is unreadable", async () => {
    const clock = vi.spyOn(performance, "now");
    const thread = { call: vi.fn(async () => {
      // The read takes the search's whole time: it is aborted at the deadline, and its thread stopped.
      clock.mockReturnValue(performance.now() + 3_600_000);
      throw new Error("Le fil de calcul des symboles a été arrêté.");
    }) };
    vi.mocked(takeSymbolSearchThread).mockReturnValue({ thread, release } as never);
    try {
      await expect(searchCountSymbols(M3_PROJECT_ID, command())).rejects.toMatchObject({ status: 500,
        message: "La recherche de symboles n’a pas pu aboutir. Relancez-la." });
      expect(release).toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
  });
});
