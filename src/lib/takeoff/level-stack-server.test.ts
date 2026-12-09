import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth/tenant-context", () => ({ getAuthenticatedContext: vi.fn() }));
vi.mock("@/lib/takeoff/preparation-repository", () => ({ assertPreparationProjectAccess: vi.fn() }));
vi.mock("@/lib/takeoff/preparation-server", () => ({ loadPreparation: vi.fn() }));
vi.mock("@/lib/takeoff/plan-location-server", () => ({ readPlanBytes: vi.fn() }));
vi.mock("@/lib/pdf/page-render-server", () => ({ renderPdfPages: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { loadTakeoffLevelStack, readTakeoffLevelProposal } from "@/lib/takeoff/level-stack-server";
import { readPlanBytes } from "@/lib/takeoff/plan-location-server";
import { loadPreparation } from "@/lib/takeoff/preparation-server";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";

const TENANT = "c7b20000-0000-4000-8000-000000000010";
const PROJECT = "c7b20000-0000-4000-8000-000000000020";
const MEMBER = "c7b20000-0000-4000-8000-000000000001";
const PLAN_FILE = "c7b20000-0000-4000-8000-000000000030";
const PLAN_SET = "c7b20000-0000-4000-8000-000000000031";

type Result = { data: unknown; error: null };
/** A query of the fake client: every filter returns it, and it resolves when awaited (or through maybeSingle). */
function query(resolve: () => Promise<Result>) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "order"]) chain[method] = () => chain;
  chain.maybeSingle = () => resolve();
  chain.then = (onFulfilled: (value: Result) => unknown, onRejected: (reason: unknown) => unknown) => resolve().then(onFulfilled, onRejected);
  return chain;
}

const level = (name: string, altitude: number) => ({ id: `id-${name}`, building: "", level: name, rank: 0, altitude_m: altitude, altitude_nature: "fini",
  altitude_datum: "NGF", altitude_source: "value", proof_source_kind: null, proof_source_id: null, proof_content_hash: null, proof_page: null,
  proof_text: null, proof_document_name: null, plans: [] });

/**
 * The stored stack, and another member's saves landing while the stack is read: each save commits right after a read
 * of the levels, before a pending read of the revision answers (the revision's answer comes one turn later).
 */
function stackSession(saves: number) {
  const state = { revision: 1, levels: [level("RDC", 31.2)] };
  let pending = saves;
  const client = { from: (table: string) => {
    if (table === "takeoff_level_stacks") {
      return query(async () => {
        await new Promise((done) => setTimeout(done, 0));
        return { data: { revision: state.revision }, error: null };
      });
    }
    return query(async () => {
      const levels = state.levels;
      if (pending > 0) {
        pending -= 1;
        state.revision += 1;
        state.levels = [level("RDC", 31.2 + state.revision / 100)];
      }
      return { data: levels, error: null };
    });
  } };
  vi.mocked(getAuthenticatedContext).mockResolvedValue({ supabase: client, tenantId: TENANT, userId: MEMBER } as never);
  return state;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertPreparationProjectAccess).mockResolvedValue(undefined as never);
});

describe("loadTakeoffLevelStack", () => {
  it("never returns levels older than the revision it returns when a save lands between the reads", async () => {
    const state = stackSession(1);
    const loaded = await loadTakeoffLevelStack({ projectId: PROJECT });
    expect(loaded.revision).toBe(state.revision);
    expect(loaded.levels).toEqual(state.levels);
  });

  it("gives up with a retryable conflict while saves keep landing", async () => {
    stackSession(10);
    await expect(loadTakeoffLevelStack({ projectId: PROJECT })).rejects.toMatchObject({ status: 409, retryable: true });
  });
});

describe("readTakeoffLevelProposal", () => {
  it("lists a page whose text was cut as only partly read, and keeps what it read", async () => {
    vi.mocked(loadPreparation).mockResolvedValue({ draft: { sources: [{ kind: "plan", plan_set_id: PLAN_SET, document_id: PLAN_FILE,
      document_name: "PLB-R+1.pdf", active: true, pages: [1], page_count: 1, page_triage: null, revision: "B" }] } } as never);
    const session = {
      from: () => query(async () => ({ data: { id: PLAN_FILE, plan_set_id: PLAN_SET, file_name: "PLB-R+1.pdf", file_path: "x", file_size_bytes: 3,
        page_count: 1, metadata: null }, error: null })),
      rpc: async () => ({ data: [{ source_kind: "plan_file", source_id: PLAN_FILE, plan_file_id: PLAN_FILE, current_copy: true, can_write: true }],
        error: null }),
    };
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ supabase: session, tenantId: TENANT, userId: MEMBER } as never);
    vi.mocked(readPlanBytes).mockResolvedValue({ bytes: new Uint8Array([1, 2, 3]) });
    vi.mocked(renderPdfPages).mockResolvedValue({ pages: [{ page: 1, failed: false, textItems: { truncated: true, pageWidth: 1000, pageHeight: 700,
      items: [{ str: "Niveau fini NGF R+1 : 34.35", eol: true, x: 40, y: 600, width: 160, height: 10, leftToRight: true }] } }],
    missingPages: [], timedOut: false } as never);
    const record = vi.fn(async () => ({ data: { id: "c7b20000-0000-4000-8000-000000000040", expires_at: "2026-12-09T12:00:00.000Z" }, error: null }));
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: record } as never);

    const outcome = await readTakeoffLevelProposal({ projectId: PROJECT });
    expect(outcome.unread).toEqual([expect.objectContaining({ page: 1, reason: "page lue en partie : texte trop dense" })]);
    expect(outcome.levels.map((entry) => [entry.level, entry.altitude_m])).toEqual([["R+1", 34.35]]);
  });
});
