import { PDFDocument, rgb } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { locationFromFileName, vectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import { preparationCalibration } from "@/lib/takeoff/vectors/worker-server";

import { readUserCorrespondences, runUserCorrespondenceCommand } from "./user-correspondence-server";

// The server of « Cette couleur est l’EF ». Ways it could be wrong, written with it:
// - a member who is not a takeoff operator previews, keeps or withdraws;
// - the company, the job, the page or the author is taken from the request instead of the session;
// - a length the client sends is kept, or one the page no longer reads;
// - a page whose scale does not serve a length gives one;
// - the database's refusals reach the member as a generic error;
// - the kept pens are read by the reading's page instead of the plan page, so a later reading forgets them.
// The plan is a fictional PDF drawn here: a blue and a red pipe at 1/50, no legend, no label.

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(), getTakeoffJobDetailByIdOrThrow: vi.fn() }));
vi.mock("@/lib/takeoff/vectors/read-server", () => ({ readAttestedTakeoffPlan: vi.fn() }));
vi.mock("@/lib/takeoff/vectors/worker-server", () => ({ preparationCalibration: vi.fn(() => null) }));
vi.mock("@/lib/takeoff/preparation-source-loader", () => ({ parsePreparationSnapshot: vi.fn((value: unknown) => value ?? null) }));

const id = (n: number) => `c1000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const [TENANT, USER, JOB, PAGE, PLAN] = [1, 2, 3, 4, 5].map(id);
const BLUE = "c:#0000ff|w:0.7|d:";

async function fictionalPlan() {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([1190.55, 841.89]);
  sheet.drawLine({ start: { x: 200, y: 841.89 - 300 }, end: { x: 483.46, y: 841.89 - 300 }, thickness: 0.7, color: rgb(0, 0, 1) });
  sheet.drawLine({ start: { x: 200, y: 841.89 - 500 }, end: { x: 483.46, y: 841.89 - 500 }, thickness: 0.7, color: rgb(0.88, 0, 0) });
  const bytes = await pdf.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

let RECORD: Record<string, unknown> & { scale: Record<string, unknown> };

type Query = { table: string; filters: Array<[string, unknown]> };
let queries: Query[];
let kept: Array<{ id: string; group_id: string; network: string; created_by: string; created_at: string }>;
let page: Record<string, unknown> | null;
let preparation: unknown;

function sessionClient() {
  const from = (table: string) => {
    const query: Query = { table, filters: [] };
    queries.push(query);
    const chain: Record<string, unknown> = {};
    for (const name of ["select", "order", "limit"]) chain[name] = () => chain;
    chain.eq = (column: string, value: unknown) => { query.filters.push([column, value]); return chain; };
    chain.is = (column: string, value: unknown) => { query.filters.push([column, value]); return chain; };
    chain.maybeSingle = async () => ({ data: table === "takeoff_jobs" ? { preparation_snapshot: preparation } : page, error: null });
    chain.then = (resolve: (value: unknown) => void) => resolve({ data: kept, error: null });
    return chain;
  };
  return { from };
}

function context(role = "engineer") {
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ tenantId: TENANT, userId: USER, tenantRole: role, supabase: sessionClient() } as never);
}

beforeEach(async () => {
  vi.clearAllMocks();
  queries = [];
  kept = [];
  preparation = null;
  vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValue({ id: JOB, status: "completed", level: "C", plan_set_id: id(9) } as never);
  const plan = await fictionalPlan();
  vi.mocked(readAttestedTakeoffPlan).mockResolvedValue(plan);
  // The page as the worker kept it, its scale verified at 1/50 (no title block prints it here).
  const stored = vectorPageRecord(readVectorPage(await extractVectorPage(new Uint8Array(plan), 1)), locationFromFileName("cvc-fictif.pdf", []));
  RECORD = { ...stored, scale: { ...stored.scale, status: "verified", denominator: 50, reason: null } } as typeof RECORD;
  page = { id: PAGE, plan_file_id: PLAN, source_page: 1, reading: RECORD };
});

describe("runUserCorrespondenceCommand", () => {
  it("previews the pen under the tap from the page's own bytes, and keeps nothing", async () => {
    context();
    const rpc = vi.fn();
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
    const answer = await runUserCorrespondenceCommand(JOB, PAGE, { action: "preview", network: "EF", point: { x: 300 / 1190.55, y: 300 / 841.89 },
      tolerance_pt: 4 });
    expect(answer).toMatchObject({ action: "preview", network: "EF", pen: { group_id: BLUE }, length_m: 5, scale_denominator: 50, kept: null });
    expect(readAttestedTakeoffPlan).toHaveBeenCalledWith(JOB, PLAN);
    expect(rpc).not.toHaveBeenCalled();
    // The page and its kept pens are read in the session's company.
    expect(queries.every((query) => query.filters.some(([column, value]) => column === "tenant_id" && value === TENANT))).toBe(true);
    // The kept pens are the plan page's, whichever reading of it they were said on.
    expect(queries.find((query) => query.table === "takeoff_vector_correspondences")?.filters)
      .toEqual(expect.arrayContaining([["plan_file_id", PLAN], ["source_page", 1], ["removed_at", null]]));
  });

  it("keeps the pen with the session's company, job, page and author once the page reads the length shown", async () => {
    context();
    const row = { id: id(10), vector_page_id: PAGE, group_id: BLUE, network: "EF", created_by: USER, created_at: "2026-12-10T08:00:00Z" };
    const rpc = vi.fn(async () => ({ data: row, error: null }));
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
    const answer = await runUserCorrespondenceCommand(JOB, PAGE, { action: "save", network: "EF", group_id: BLUE, expected_length_m: 5 });
    expect(rpc).toHaveBeenCalledWith("save_takeoff_vector_correspondence",
      { p_tenant: TENANT, p_job: JOB, p_page: PAGE, p_actor: USER, p_group: BLUE, p_network: "EF", p_kept: [] });
    expect(answer).toEqual({ action: "saved", length_m: 5,
      correspondence: { id: id(10), group_id: BLUE, network: "EF", created_at: row.created_at, mine: true } });
  });

  it("refuses a length the page no longer reads, before writing anything", async () => {
    context();
    const rpc = vi.fn();
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
    await expect(runUserCorrespondenceCommand(JOB, PAGE, { action: "save", network: "EF", group_id: BLUE, expected_length_m: 6 }))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/La longueur a changé/) });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("says the database's refusals in words", async () => {
    context();
    for (const [message, said] of [["TAKEOFF_VECTOR_CORRESPONDENCE_TAKEN", /déjà associée à un autre réseau/],
      ["TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT", /40 couleurs associées/],
      ["TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED", /La longueur a changé/]] as const) {
      vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: vi.fn(async () => ({ data: null, error: { message, code: "23505" } })) } as never);
      await expect(runUserCorrespondenceCommand(JOB, PAGE, { action: "save", network: "EF", group_id: BLUE, expected_length_m: 5 }))
        .rejects.toMatchObject({ status: 409, message: expect.stringMatching(said) });
    }
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: vi.fn(async () => ({ data: null, error: null })) } as never);
    await expect(runUserCorrespondenceCommand(JOB, PAGE, { action: "save", network: "EF", group_id: BLUE, expected_length_m: 5 }))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Seul un ingénieur de l’affaire/) });
  });

  it("refuses a member who is not a takeoff operator, whatever the command", async () => {
    context("viewer");
    const rpc = vi.fn();
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
    for (const command of [{ action: "preview", network: "EF", group_id: BLUE }, { action: "save", network: "EF", group_id: BLUE, expected_length_m: 5 },
      { action: "remove", id: id(10) }]) {
      await expect(runUserCorrespondenceCommand(JOB, PAGE, command)).rejects.toMatchObject({ status: 403 });
    }
    expect(rpc).not.toHaveBeenCalled();
    expect(readAttestedTakeoffPlan).not.toHaveBeenCalled();
  });

  it("refuses a page whose scale does not serve a length, and a job still being read", async () => {
    context();
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: vi.fn() } as never);
    page = { ...page!, reading: { ...RECORD, scale: { ...RECORD.scale, status: "format" } } };
    await expect(runUserCorrespondenceCommand(JOB, PAGE, { action: "preview", network: "EF", group_id: BLUE }))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/L’échelle de cette page/) });
    vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValue({ id: JOB, status: "processing", level: "C", plan_set_id: id(9) } as never);
    await expect(runUserCorrespondenceCommand(JOB, PAGE, { action: "preview", network: "EF", group_id: BLUE }))
      .rejects.toMatchObject({ status: 409 });
    expect(readAttestedTakeoffPlan).not.toHaveBeenCalled();
  });

  it("withdraws through the database with the session's identity", async () => {
    context();
    const rpc = vi.fn(async () => ({ data: { id: id(10), removed_at: "2026-12-10T09:00:00Z" }, error: null }));
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
    await expect(runUserCorrespondenceCommand(JOB, PAGE, { action: "remove", id: id(10) })).resolves.toEqual({ action: "removed", id: id(10) });
    expect(rpc).toHaveBeenCalledWith("remove_takeoff_vector_correspondence",
      { p_tenant: TENANT, p_job: JOB, p_page: PAGE, p_actor: USER, p_id: id(10) });
  });

  it("reads the page with the calibration the job's preparation gives it, and names the pens it reads with", async () => {
    context();
    preparation = { preparation: { conventions: {} } };
    kept = [{ id: id(11), group_id: "c:#e00000|w:0.7|d:", network: "EU", created_by: USER, created_at: "2026-12-10T07:00:00Z" }];
    const rpc = vi.fn(async () => ({ data: null, error: { message: "TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED", code: "40001" } }));
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
    await expect(runUserCorrespondenceCommand(JOB, PAGE, { action: "save", network: "EF", group_id: BLUE, expected_length_m: 5 }))
      .rejects.toMatchObject({ status: 409 });
    expect(preparationCalibration).toHaveBeenCalledWith(preparation, PLAN, 1);
    expect(rpc).toHaveBeenCalledWith("save_takeoff_vector_correspondence", expect.objectContaining({ p_kept: [id(11)] }));
  });

  it("says a withdrawal the database refuses as a refusal, not as a row gone", async () => {
    context();
    vi.mocked(createServiceRoleClient).mockReturnValue({ rpc: vi.fn(async () => ({ data: null,
      error: { message: "TAKEOFF_VECTOR_CORRESPONDENCE_REFUSED", code: "42501" } })) } as never);
    await expect(runUserCorrespondenceCommand(JOB, PAGE, { action: "remove", id: id(10) }))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/retire une couleur associée/) });
  });
});

describe("readUserCorrespondences", () => {
  it("lists the page's kept pens for any reader, saying only whether the reader said them", async () => {
    context("viewer");
    kept = [{ id: id(10), group_id: BLUE, network: "EF", created_by: id(77), created_at: "2026-12-10T08:00:00Z" }];
    await expect(readUserCorrespondences(JOB, PAGE)).resolves.toEqual({
      correspondences: [{ id: id(10), group_id: BLUE, network: "EF", created_at: "2026-12-10T08:00:00Z", mine: false }],
    });
  });
});
