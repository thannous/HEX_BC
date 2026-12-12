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
type Asked = { columns: string; eq: Record<string, unknown>; range: [number, number] | null };
/** A query of the fake client: every filter returns it, and it resolves when awaited (or through maybeSingle). */
function query(resolve: (asked: Asked) => Promise<Result>) {
  const asked: Asked = { columns: "", eq: {}, range: null };
  const chain: Record<string, unknown> = {};
  chain.select = (columns: string) => { asked.columns = columns; return chain; };
  chain.eq = (column: string, value: unknown) => { asked.eq[column] = value; return chain; };
  chain.order = () => chain;
  chain.range = (from: number, to: number) => { asked.range = [from, to]; return chain; };
  chain.maybeSingle = () => resolve(asked);
  chain.then = (onFulfilled: (value: Result) => unknown, onRejected: (reason: unknown) => unknown) => resolve(asked).then(onFulfilled, onRejected);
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
    if (table === "takeoff_level_plans") return query(async () => ({ data: [], error: null }));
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

/** PostgREST's max_rows of supabase/config.toml: it bounds every answer, embedded rows included. */
const MAX_ROWS = 1000;
const link = (levelId: string, page: number) => ({ level_id: levelId, source_kind: "plan_file", source_id: PLAN_FILE,
  content_hash: "a".repeat(64), page, document_name: "PLB-R+1.pdf", plan_revision: "B", zone: null, basis: "printed" });
const withoutLevel = (row: ReturnType<typeof link>) => {
  const sheet: Partial<ReturnType<typeof link>> = { ...row };
  delete sheet.level_id;
  return sheet;
};
const sheetOf = withoutLevel(link("id-RDC", 1));

/** A stack whose level links more pages than one answer holds; a save may land while its links are read page by page. */
function linkedStackSession(links: number, saveOnPage: number | null = null) {
  const state = { revision: 1, levels: [level("RDC", 31.2)], links: Array.from({ length: links }, (_, index) => link("id-RDC", index + 1)) };
  const ranges: Array<[number, number]> = [];
  const client = { from: (table: string) => query(async (asked) => {
    if (table === "takeoff_level_stacks") return { data: { revision: state.revision }, error: null };
    if (table === "takeoff_building_levels") {
      const embedded = asked.columns.includes("takeoff_level_plans(");
      return { data: state.levels.map((row) => ({ ...row,
        plans: embedded ? state.links.filter((entry) => entry.level_id === row.id).slice(0, MAX_ROWS).map(withoutLevel) : undefined })),
      error: null };
    }
    const [from, to] = asked.range ?? [0, Infinity];
    ranges.push([from, to]);
    const page = state.links.slice(from, Math.min(to + 1, from + MAX_ROWS));
    if (saveOnPage !== null && ranges.length === saveOnPage) {
      saveOnPage = null;
      state.revision += 1;
      state.links = [...state.links, link("id-RDC", state.links.length + 1)];
    }
    return { data: page, error: null };
  }) };
  vi.mocked(getAuthenticatedContext).mockResolvedValue({ supabase: client, tenantId: TENANT, userId: MEMBER } as never);
  return { state, ranges };
}

describe("loadTakeoffLevelStack: the links of a level", () => {
  it("loads every link of a level past the answer's row limit", async () => {
    linkedStackSession(1200);
    const loaded = await loadTakeoffLevelStack({ projectId: PROJECT });
    expect(loaded.levels[0].plans).toHaveLength(1200);
    expect(loaded.levels[0].plans[1199]).toEqual({ ...sheetOf, page: 1200 });
  });

  it("reads the stack again when a save lands between two pages of links", async () => {
    const { state, ranges } = linkedStackSession(1200, 1);
    const loaded = await loadTakeoffLevelStack({ projectId: PROJECT });
    expect(loaded.revision).toBe(2);
    expect(loaded.levels[0].plans).toHaveLength(state.links.length);
    expect(ranges.filter(([from]) => from === 0)).toHaveLength(2);
  });
});

describe("readTakeoffLevelProposal", () => {
  beforeEach(() => {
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
  });

  it("keeps sections first under the page limit and skips schematics", async () => {
    vi.mocked(loadPreparation).mockResolvedValue({ draft: { sources: [{ kind: "plan", plan_set_id: PLAN_SET,
      document_id: PLAN_FILE, document_name: "PLB-R+1.pdf", active: true, pages: [], page_count: 63, revision: "B",
      page_triage: { accepted: true, pages: [
        { page: 63, type: "coupe" }, { page: 2, type: "schema" }, { page: 62, type: "coupe" },
      ] },
    }] } } as never);
    await readTakeoffLevelProposal({ projectId: PROJECT });
    expect(vi.mocked(renderPdfPages).mock.calls[0][1].pages).toEqual([62, 63, 1, ...Array.from({ length: 57 }, (_, i) => i + 3)]);
  });

  it("lists a page whose text was cut as only partly read, and keeps what it read", async () => {
    vi.mocked(loadPreparation).mockResolvedValue({ draft: { sources: [{ kind: "plan", plan_set_id: PLAN_SET, document_id: PLAN_FILE,
      document_name: "PLB-R+1.pdf", active: true, pages: [1], page_count: 1, page_triage: null, revision: "B" }] } } as never);
    const outcome = await readTakeoffLevelProposal({ projectId: PROJECT });
    expect(outcome.unread).toEqual([expect.objectContaining({ page: 1, reason: "page lue en partie : texte trop dense" })]);
    expect(outcome.levels.map((entry) => [entry.level, entry.altitude_m])).toEqual([["R+1", 34.35]]);
  });
});

describe("readTakeoffLevelProposal: the plan revisions the member retained", () => {
  const FILE_A = "c7b20000-0000-4000-8000-0000000000a1";
  const FILE_B = "c7b20000-0000-4000-8000-0000000000b1";
  const HASH: Record<string, string> = { [FILE_A]: "a".repeat(64), [FILE_B]: "b".repeat(64) };
  const ALTITUDE: Record<string, string> = { [FILE_A]: "34.00", [FILE_B]: "35.00" };
  const plan = (id: string, revision: string) => ({ kind: "plan", plan_set_id: PLAN_SET, document_id: id, document_name: `PLB-01 ind ${revision}.pdf`,
    content_hash: HASH[id], active: true, pages: [1], page_count: 1, page_triage: null, revision, logical_document_id: null,
    plan_identity: { number: "PLB-01", building: null, level: null, discipline: null, revision } });

  function twoRevisions(decisions: unknown[]) {
    vi.mocked(loadPreparation).mockResolvedValue({ draft: { provenance: { kind: "dossier" }, conventions: {}, sources: [plan(FILE_A, "A"), plan(FILE_B, "B")],
      plan_revision_decisions: decisions } } as never);
    const session = {
      from: () => query(async (asked) => ({ data: { id: asked.eq.id, plan_set_id: PLAN_SET, file_name: `${asked.eq.id}.pdf`, file_path: "x",
        file_size_bytes: 1, page_count: 1, metadata: null }, error: null })),
      rpc: async (_name: string, args: { p_plan_file_id: string }) => ({ data: [{ source_kind: "plan_file", source_id: args.p_plan_file_id,
        plan_file_id: args.p_plan_file_id, current_copy: true, can_write: true }], error: null }),
    };
    vi.mocked(getAuthenticatedContext).mockResolvedValue({ supabase: session, tenantId: TENANT, userId: MEMBER } as never);
    vi.mocked(readPlanBytes).mockImplementation(async (_tenant, file) => ({ bytes: new TextEncoder().encode(file.id) }));
    vi.mocked(renderPdfPages).mockImplementation(async (bytes) => {
      const id = new TextDecoder().decode(bytes as Uint8Array);
      return { pages: [{ page: 1, failed: false, textItems: { truncated: false, pageWidth: 1000, pageHeight: 700,
        items: [{ str: `Niveau fini NGF R+1 : ${ALTITUDE[id]}`, eol: true, x: 40, y: 600, width: 160, height: 10, leftToRight: true }] } }],
      missingPages: [], timedOut: false } as never;
    });
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: async () => ({ data: { id: "c7b20000-0000-4000-8000-000000000041",
      expires_at: "2026-12-09T12:00:00.000Z" }, error: null }) } as never);
    return readTakeoffLevelProposal({ projectId: PROJECT });
  }

  it("reads only the revision the member retained", async () => {
    const outcome = await twoRevisions([{ left: { document_id: FILE_A, content_hash: HASH[FILE_A] },
      right: { document_id: FILE_B, content_hash: HASH[FILE_B] }, choice: "right" }]);
    expect(outcome.levels).toHaveLength(1);
    expect(outcome.levels[0]).toMatchObject({ level: "R+1", altitude_m: 35, conflict: false });
    expect(outcome.levels[0].plans.map((entry) => entry.source_id)).toEqual([FILE_B]);
    expect(outcome.sheets).toBe(1);
  });

  it("reads both revisions when the member chose none", async () => {
    const outcome = await twoRevisions([]);
    expect(outcome.levels[0]).toMatchObject({ level: "R+1", conflict: true });
    expect(outcome.levels[0].plans.map((entry) => entry.source_id).sort()).toEqual([FILE_A, FILE_B]);
  });
});
