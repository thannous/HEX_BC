import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(async () => ({})) }));
vi.mock("@/lib/takeoff/vectors/read-server", () => ({ readAttestedTakeoffPlan: vi.fn(async () => new ArrayBuffer(8)) }));
vi.mock("@/lib/takeoff/vectors/extraction", () => ({ extractVectorPage: vi.fn() }));
vi.mock("@/lib/takeoff/vectors/pipeline", () => ({ readVectorPage: vi.fn(() => ({ mode: "raster", groups: [] })) }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { sheetBandsViewSchema } from "@/lib/takeoff/sheet-band-contracts";
import { decideSheetBand, readSheetBands } from "@/lib/takeoff/sheet-band-server";
import { BUBBLES, FIRST, firstSheet, markAt, PAGE, ROOMS, SECOND, secondSheet } from "@/lib/takeoff/sheet-band.test-fixtures";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import type { PageAnchors } from "@/lib/takeoff/rules/registration";

// The band's server over a database double that applies the filters it is asked: one analysis (a launch of two takeoffs,
// the two zone sheets of a fictional R+1), the poste's answers, the sheets' readings, their location, and its retained
// marks. What the member sees: the band, its doublons, and the level's marks to count once, only while the band counts
// and only for two zones of one building. Fictional identifiers and plans.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const LAUNCH = "33333333-3333-4333-8333-333333333333";
const SET = "44444444-4444-4444-8444-444444444444";
const ITEM = "d0000000-0000-4000-8000-000000000001";
const JOB = { z1: "f0000000-0000-4000-8000-000000000001", z2: "f0000000-0000-4000-8000-000000000002" };
const FILE = { z1: "b0000000-0000-4000-8000-000000000001", z2: "b0000000-0000-4000-8000-000000000002" };
const PLAN = { z1: "a0000000-0000-4000-8000-000000000001", z2: "a0000000-0000-4000-8000-000000000002" };
const ANSWER = { z1: "e0000000-0000-4000-8000-000000000001", z2: "e0000000-0000-4000-8000-000000000002" };
const COUNT_PAGE = { z1: "c0000000-0000-4000-8000-000000000001", z2: "c0000000-0000-4000-8000-000000000002" };
const MARK = { z1Wc: "90000000-0000-4000-8000-000000000001", z1Only: "90000000-0000-4000-8000-000000000002",
  z2Wc: "90000000-0000-4000-8000-000000000003" };
const DIGEST = { z1: "a".repeat(64), z2: "b".repeat(64) };

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
let rpcError: { message: string; code: string } | null;

function client() {
  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.eq = (column: string, value: unknown) => { filters.push((row) => row[column] === value); return builder; };
    builder.in = (column: string, values: unknown[]) => { filters.push((row) => values.includes(row[column])); return builder; };
    builder.limit = () => Promise.resolve({ data: (tables[table] ?? []).filter((row) => filters.every((keep) => keep(row))), error: null });
    return builder;
  };
  const rpc = (name: string, args: Record<string, unknown>) => {
    calls.push({ name, args });
    return Promise.resolve({ data: { done: true }, error: rpcError });
  };
  return { from, rpc };
}

function member(role: "admin" | "engineer" | "director") {
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { supabase: client(), tenantId: TENANT, userId: MEMBER, tenantRole: role },
    project: { id: PROJECT, user_id: MEMBER, is_archived: false },
  } as never);
}

type Seed = { anchors: { z1: PageAnchors | null; z2: PageAnchors | null }; buildings?: { z1: string | null; z2: string | null };
  zones?: { z1: string | null; z2: string | null } };

function seed({ anchors, buildings = { z1: "A", z2: "A" }, zones = { z1: "Z1", z2: "Z2" } }: Seed) {
  const scope = { tenant_id: TENANT, project_id: PROJECT };
  const sheet = (zone: "z1" | "z2", name: string) => ({
    job: { id: JOB[zone], launch_request_id: LAUNCH, plan_set_id: SET, status: "completed", ...scope },
    answer: { id: ANSWER[zone], job_id: JOB[zone], item_id: ITEM, plan_file_id: FILE[zone], plan_logical_id: PLAN[zone],
      plan_content_sha256: DIGEST[zone], searched_pages: [1], unreadable_pages: [], replaces_answer_id: null, ...scope },
    page: { id: `vp-${zone}`, job_id: JOB[zone], plan_file_id: FILE[zone], source_file_name: `${name} (3).pdf`, source_page: 1,
      location: { level: "R+1", zone: zones[zone] }, denominator: 50, size: [PAGE.width, PAGE.height],
      has_anchors: anchors[zone] ? 1 : null, rule_anchors: anchors[zone], tenant_id: TENANT },
    location: { plan_file_id: FILE[zone], content_hash: DIGEST[zone], revision: 1, building: buildings[zone], level: null, ...scope },
    countPage: { id: COUNT_PAGE[zone], page: 1, width: PAGE.width, height: PAGE.height, plan_logical_id: PLAN[zone],
      plan_content_sha256: DIGEST[zone], tenant_id: TENANT },
  });
  const [z1, z2] = [sheet("z1", "R+1 Z1"), sheet("z2", "R+1 Z2")];
  // A WC drawn in the band, marked on both sheets; a lavabo outside it, on Z1 only.
  const marks = [
    { ...markAt(MARK.z1Wc, [34, 8], FIRST), page: "z1" as const },
    { ...markAt(MARK.z1Only, [12, 8], FIRST), page: "z1" as const },
    { ...markAt(MARK.z2Wc, [34.08, 8.05], SECOND), page: "z2" as const },
  ];
  tables = {
    takeoff_jobs: [z1.job, z2.job],
    takeoff_item_answers: [z1.answer, z2.answer],
    takeoff_vector_pages: [z1.page, z2.page],
    takeoff_plan_locations: [z1.location, z2.location],
    takeoff_count_pages: [z1.countPage, z2.countPage],
    takeoff_count_marks: marks.map(({ id, x, y, page }) => ({ id, x, y, page_id: COUNT_PAGE[page], tenant_id: TENANT })),
    takeoff_count_mark_attributions: marks.map(({ id, page }) => ({ mark_id: id, answer_id: ANSWER[page], page_id: COUNT_PAGE[page],
      state: "retained", ...scope })),
    takeoff_sheet_band_anchors: [],
    takeoff_sheet_band_decisions: [],
    takeoff_sheet_band_distinct_marks: [],
  };
}

const decision = (values: { decision: "confirmed" | "rejected"; dx: number; dy: number; sha?: string }) => ({
  first_plan_logical_id: PLAN.z1, first_plan_content_sha256: values.sha ?? DIGEST.z1, first_page: 1,
  second_plan_logical_id: PLAN.z2, second_plan_content_sha256: DIGEST.z2, second_page: 1, decision: values.decision,
  dx: values.dx, dy: values.dy, decided_at: "2026-12-09T08:00:00Z", tenant_id: TENANT, project_id: PROJECT });

beforeEach(() => {
  calls.length = 0;
  rpcError = null;
  member("engineer");
});

const read = async () => sheetBandsViewSchema.parse(await readSheetBands(PROJECT, { itemId: ITEM, jobId: JOB.z2 }));

describe("readSheetBands", () => {
  it("finds the band of the two zones of one building's level and says the poste's doublon is to count once", async () => {
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) } });
    const view = await read();
    expect(view.canEdit).toBe(true);
    expect(view.levels).toHaveLength(1);
    const [level] = view.levels;
    expect(level).toMatchObject({ level: "R+1", building: "A", label: "Z1/Z2", retained: 3, duplicates: 1,
      sentence: "dont 1 à compter une fois sur la bande commune Z1/Z2 : 1 à déduire" });
    const [band] = level.bands;
    expect(band).toMatchObject({ status: "registered", state: "automatic" });
    expect(band.pairs.map((pair) => [pair.first.markId, pair.second.markId, pair.counted])).toEqual([[MARK.z1Wc, MARK.z2Wc, true]]);
    expect(band.shown?.first).not.toBeNull();
  });

  it("only proposes the band of sheets whose building is not known", async () => {
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) }, buildings: { z1: null, z2: null } });
    const [level] = (await read()).levels;
    expect(level.bands[0]).toMatchObject({ status: "registered", state: "to_confirm" });
    expect(level).toMatchObject({ duplicates: 0, sentence: null });
  });

  it("never pairs two buildings, nor two sheets of one zone", async () => {
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) }, buildings: { z1: "A", z2: "B" } });
    expect((await read()).levels).toEqual([]);
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) }, zones: { z1: "Z1", z2: "Z1" } });
    const [level] = (await read()).levels;
    expect(level).toMatchObject({ bands: [], duplicates: 0 });
  });

  it("counts both marks the member called two different elements", async () => {
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) } });
    const [low, high] = [MARK.z1Wc, MARK.z2Wc].sort();
    tables.takeoff_sheet_band_distinct_marks = [{ mark_id: low, other_mark_id: high, tenant_id: TENANT }];
    const [level] = (await read()).levels;
    expect(level).toMatchObject({ duplicates: 0, sentence: null });
    expect(level.bands[0].pairs).toEqual([expect.objectContaining({ distinct: true, counted: false })]);
  });

  it("counts nothing once on a proposed band until the member confirms it", async () => {
    seed({ anchors: { z1: firstSheet(BUBBLES), z2: secondSheet(BUBBLES) } });
    const proposed = (await read()).levels[0].bands[0];
    expect(proposed).toMatchObject({ status: "proposed", state: "to_confirm" });
    tables.takeoff_sheet_band_decisions = [decision({ decision: "confirmed", dx: proposed.translation!.dx, dy: proposed.translation!.dy })];
    const [level] = (await read()).levels;
    expect(level.bands[0].state).toBe("confirmed");
    expect(level.duplicates).toBe(1);
  });

  it("keeps a refusal given for an earlier copy of a sheet: nothing counts once until confirmed anew", async () => {
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) } });
    tables.takeoff_sheet_band_decisions = [decision({ decision: "rejected", dx: 28, dy: -1, sha: "c".repeat(64) })];
    const [level] = (await read()).levels;
    expect(level.bands[0].state).toBe("to_confirm_again");
    expect(level.duplicates).toBe(0);
  });

  it("reads the anchors only the band reads, and tells a sheet that has none", async () => {
    seed({ anchors: { z1: null, z2: secondSheet(ROOMS) } });
    let [level] = (await read()).levels;
    expect(level.sheets.find((sheet) => sheet.zone === "Z1")?.missingAnchors).toBe(true);
    expect(level.bands[0]).toMatchObject({ status: "unregistered", reason: "no_anchor" });
    tables.takeoff_sheet_band_anchors = [{ vector_page_id: "vp-z1", anchors: firstSheet(ROOMS), tenant_id: TENANT }];
    [level] = (await read()).levels;
    expect(level.bands[0].state).toBe("automatic");
    expect(level.sheets.every((sheet) => !sheet.missingAnchors)).toBe(true);
  });

  it("is empty for a reading analysed alone (one PDF holding both zones is not paired)", async () => {
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) } });
    tables.takeoff_jobs = tables.takeoff_jobs.map((job) => ({ ...job, launch_request_id: null }));
    expect((await read()).levels).toEqual([]);
  });
});

describe("decideSheetBand", () => {
  const band = { kind: "band" as const, first: { planLogicalId: PLAN.z1, planContentSha256: DIGEST.z1, page: 1 },
    second: { planLogicalId: PLAN.z2, planContentSha256: DIGEST.z2, page: 1 }, decision: "confirmed" as const,
    translation: { dx: 28, dy: -1 }, band: [33, 3, 43, 31] as [number, number, number, number] };

  it("hands the member's confirmation to the database's writer", async () => {
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) } });
    await expect(decideSheetBand(PROJECT, band)).resolves.toEqual({ done: true });
    expect(calls).toEqual([{ name: "decide_takeoff_sheet_band", args: { p_project_id: PROJECT,
      p_first: { plan_logical_id: PLAN.z1, plan_content_sha256: DIGEST.z1, page: 1 },
      p_second: { plan_logical_id: PLAN.z2, plan_content_sha256: DIGEST.z2, page: 1 }, p_decision: "confirmed", p_dx: 28, p_dy: -1,
      p_band: [33, 3, 43, 31] } }]);
  });

  it("keeps two marks apart through the database's writer", async () => {
    seed({ anchors: { z1: firstSheet(ROOMS), z2: secondSheet(ROOMS) } });
    await decideSheetBand(PROJECT, { kind: "distinct", markId: MARK.z1Wc, otherMarkId: MARK.z2Wc, distinct: true });
    expect(calls).toEqual([{ name: "separate_takeoff_band_marks", args: { p_project_id: PROJECT, p_mark_id: MARK.z1Wc,
      p_other_mark_id: MARK.z2Wc, p_distinct: true } }]);
  });

  const text = { texts: [{ str: "Bureau 12", x: 10, y: 10 }], paths: [], points: [], groups: [], layers: [] };
  const scan = { texts: [], paths: [], points: [], groups: [], layers: [] };
  const writes = () => calls.filter((entry) => entry.name === "write_takeoff_sheet_band_anchors");
  function serviceWrites() {
    const service = client();
    vi.mocked(createServiceRoleClient).mockReturnValue(service as never);
  }

  it("recomputes the anchors the sheets lack, each PDF read within its time, a failing sheet skipped and said", async () => {
    seed({ anchors: { z1: null, z2: null } });
    serviceWrites();
    vi.mocked(extractVectorPage).mockReset().mockRejectedValueOnce(new Error("délai dépassé")).mockResolvedValueOnce(text as never);
    await expect(decideSheetBand(PROJECT, { kind: "anchors", itemId: ITEM, jobId: JOB.z2 })).resolves.toEqual({ done: true,
      computed: 1, unreadable: 0, skipped: [{ sheet: "R+1 Z1", reason: "la page n’a pas pu être lue à temps" }] });
    expect(vi.mocked(extractVectorPage).mock.calls.map(([, page, options]) => [page, options])).toEqual([[1, { timeoutMs: 8000 }],
      [1, { timeoutMs: 8000 }]]);
    expect(writes()).toEqual([{ name: "write_takeoff_sheet_band_anchors",
      args: expect.objectContaining({ p_tenant_id: TENANT, p_vector_page_id: "vp-z2", p_actor_id: MEMBER }) }]);
  });

  it("records a scan so that the next tap skips it and reads only the others", async () => {
    seed({ anchors: { z1: null, z2: secondSheet(ROOMS) } });
    serviceWrites();
    vi.mocked(extractVectorPage).mockReset().mockResolvedValueOnce(scan as never);
    await expect(decideSheetBand(PROJECT, { kind: "anchors", itemId: ITEM, jobId: JOB.z2 })).resolves.toEqual({ done: true,
      computed: 0, unreadable: 1, skipped: [{ sheet: "R+1 Z1", reason: "plan numérisé, sans texte à recaler" }] });
    const [recorded] = writes();
    expect(recorded.args.p_anchors).toMatchObject({ scan: true, texts: [], lines: [] });
    tables.takeoff_sheet_band_anchors = [{ vector_page_id: "vp-z1", anchors: recorded.args.p_anchors, tenant_id: TENANT }];
    const [level] = (await read()).levels;
    expect(level.sheets.find((sheet) => sheet.zone === "Z1")).toMatchObject({ scan: true, missingAnchors: false });
    await expect(decideSheetBand(PROJECT, { kind: "anchors", itemId: ITEM, jobId: JOB.z2 })).resolves.toEqual({ done: true,
      computed: 0, unreadable: 0, skipped: [] });
    expect(extractVectorPage).toHaveBeenCalledTimes(1);
  });

  it("refuses a member who may only read, and words the database's refusals", async () => {
    member("director");
    await expect(decideSheetBand(PROJECT, band)).rejects.toMatchObject({ status: 403 });
    expect(calls).toEqual([]);
    member("engineer");
    rpcError = { message: "TAKEOFF_SHEET_BAND_NOT_FOUND", code: "P0002" };
    await expect(decideSheetBand(PROJECT, band)).rejects.toMatchObject({ status: 404 });
    await expect(decideSheetBand(PROJECT, { ...band, translation: null })).rejects.toMatchObject({ status: 422 });
  });
});
