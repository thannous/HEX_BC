import { PDFDocument } from "pdf-lib";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/takeoff/vectors/read-server", () => ({ readAttestedTakeoffPlan: vi.fn() }));
vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
// The plan's images hold no label here: the OCR of raster images has its own tests (count-mark-label-ocr-server.test.ts).
vi.mock("@/lib/takeoff/count-mark-label-ocr-server", () => ({ readPageImageWords: vi.fn(async () => ({ texts: [], complete: true })) }));
vi.mock("@/lib/takeoff/vectors/extraction", async (original) => {
  const actual = await original<typeof import("@/lib/takeoff/vectors/extraction")>();
  return { ...actual, createVectorDocumentReader: vi.fn() };
});

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { countMarksLocateResultSchema } from "@/lib/takeoff/count-mark-locate-contracts";
import { createVectorDocumentReader, type VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";

import { POST } from "./route";

// « Situer sur le plan » through its route, over a database double: only an operator of the affaire may ask; the answer is
// read in the member's tenant and affaire; the labels its counted observation cites become proposals written by the
// database's command, whose answer gives the counts; an answer that already has them is answered without reading its plan
// or writing. Fictional identifiers and texts.

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const OWNER = "22222222-2222-4222-8222-222222222222";
const ANSWER = "a0000000-0000-4000-8000-000000000001";
const ITEM = "b0000000-0000-4000-8000-000000000001";
const JOB = "f0000000-0000-4000-8000-000000000001";
const FILE = "c0000000-0000-4000-8000-000000000001";

type Rows = Record<string, Array<Record<string, unknown>>>;
let rows: Rows;
const reads: string[] = [];
const rpc = vi.fn();
const reader = { read: vi.fn<ReturnType<typeof createVectorDocumentReader>["read"]>(), close: vi.fn(async () => {}) };

function database() {
  return {
    from(table: string) {
      reads.push(table);
      const filters: Record<string, (value: unknown) => boolean> = {};
      let window: [number, number] = [0, Infinity];
      // The API's `max_rows` (1,000): a read never returns more, whatever range it asks.
      const result = () => (rows[table] ?? []).filter((row) => Object.entries(filters).every(([column, keep]) => keep(row[column])))
        .slice(window[0], window[1] + 1).slice(0, 1000);
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => { filters[column] = (cell) => cell === value; return builder; },
        in: (column: string, values: unknown[]) => { filters[column] = (cell) => values.includes(cell); return builder; },
        order: () => builder,
        range: (from: number, to: number) => { window = [from, to]; return builder; },
        maybeSingle: () => Promise.resolve({ data: result()[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => unknown) => resolve({ data: result(), error: null }),
      };
      return builder;
    },
  };
}

function access(role: "admin" | "engineer" | "viewer", owner = OWNER) {
  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { supabase: database(), tenantId: TENANT, userId: OWNER, tenantRole: role },
    project: { id: PROJECT, user_id: owner, is_archived: false },
  } as never);
}

function sheet(page: number): VectorPageExtraction {
  return { page, pages: 2, width: 600, height: 400, userUnit: 1, rotate: 0, layers: [], groups: [], paths: [], points: new Float32Array(),
    texts: [{ str: "WC", x: 100, y: 100, width: 10, height: 8, angle: 0 }, { str: "WC", x: 300, y: 100, width: 10, height: 8, angle: 0 }],
    counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 } };
}

function post(body: unknown) {
  return POST(new Request(`http://localhost/api/affaires/${PROJECT}/takeoff/count-marks/locate`, { method: "POST",
    headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ projectId: PROJECT }) });
}

beforeEach(async () => {
  vi.clearAllMocks();
  reads.length = 0;
  rows = {
    takeoff_item_answers: [{ id: ANSWER, tenant_id: TENANT, project_id: PROJECT, job_id: JOB, item_id: ITEM, list_revision_id: "r1",
      plan_file_id: FILE, outcome: "measured" }],
    takeoff_item_answer_observations: [
      { tenant_id: TENANT, answer_id: ANSWER, ordinal: 1, role: "contribution", source: "model", page: 2, method: "symbol_count", unit: "u",
        evidence: "Deux « WC » sur le schéma fictif", confidence: 0.8 },
      { tenant_id: TENANT, answer_id: ANSWER, ordinal: 2, role: "contribution", source: "model", page: 2, method: "symbol_count", unit: "u",
        evidence: "Deux « LM » sur le schéma fictif", confidence: 0.8 }],
    takeoff_list_revision_entries: [{ revision_id: "r1", item_id: ITEM, label: "WC (fictif)", expected_unit: "u" }],
    takeoff_count_mark_proposals: [],
  };
  const document = await PDFDocument.create();
  document.addPage([600, 400]);
  document.addPage([600, 400]);
  const bytes = await document.save();
  vi.mocked(readAttestedTakeoffPlan).mockResolvedValue(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  vi.mocked(createVectorDocumentReader).mockReturnValue(reader);
  reader.read.mockImplementation(async (page) => sheet(page));
  rpc.mockResolvedValue({ data: { already: false, effective: true, marks: 2, located: 1 }, error: null });
  vi.mocked(createServiceRoleClient).mockReturnValue({ rpc } as never);
});

describe("POST /api/affaires/{projectId}/takeoff/count-marks/locate", () => {
  it("refuses a member who may not correct the affaire's marks, before reading anything", async () => {
    access("engineer", "99999999-9999-4999-8999-999999999999");
    const response = await post({ answerId: ANSWER });
    expect(response.status).toBe(403);
    expect(reads).toEqual([]);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("reads the two cited marks from the second sheet of an actual PDF", async () => {
    access("engineer");
    const document = await PDFDocument.create();
    document.addPage([600, 400]);
    const sheet = document.addPage([600, 400]);
    for (const x of [100, 300]) sheet.drawText("WC", { x, y: 200, size: 12 });
    const bytes = await document.save();
    vi.mocked(readAttestedTakeoffPlan).mockResolvedValue(bytes.slice().buffer);
    const actual = await vi.importActual<typeof import("@/lib/takeoff/vectors/extraction")>("@/lib/takeoff/vectors/extraction");
    vi.mocked(createVectorDocumentReader).mockImplementationOnce(actual.createVectorDocumentReader);

    const response = await post({ answerId: ANSWER });
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ answerId: ANSWER, already: false, marks: 2, located: 1, unlocated: 1, unread: 0 });
    const marks = rpc.mock.calls[0][1].p_marks;
    expect(marks).toMatchObject([
      { page: 2, proposals: [{ method: "label_text", observation_ordinal: 1 }] },
      { page: 2, proposals: [{ method: "label_text", observation_ordinal: 1 }] },
    ]);
    expect(marks[0].x).toBeCloseTo(0.18, 1);
    expect(marks[1].x - marks[0].x).toBeCloseTo(200 / 600, 4);
  });

  it("proposes the cited labels through the command and says what it located", async () => {
    access("engineer");
    const response = await post({ answerId: ANSWER });
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(countMarksLocateResultSchema.parse(data)).toEqual({ answerId: ANSWER, already: false, marks: 2, located: 1, unlocated: 1,
      unread: 0 });
    expect(reader.read).toHaveBeenCalledWith(2, { timeoutMs: expect.any(Number) });
    expect(reader.close).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledTimes(1);
    const [name, args] = rpc.mock.calls[0];
    expect(name).toBe("locate_takeoff_answer_count_marks");
    expect(args).toMatchObject({ p_tenant_id: TENANT, p_project_id: PROJECT, p_actor_id: OWNER, p_answer_id: ANSWER,
      p_pages: [{ page: 2, geometry: expect.objectContaining({ width: 600, height: 400 }) }] });
    expect(args.p_marks).toHaveLength(2);
    for (const mark of args.p_marks) {
      expect(mark.proposals).toEqual([expect.objectContaining({ item_id: ITEM, method: "label_text", state: "proposed", observation_ordinal: 1 })]);
    }
  });

  it("answers an answer already located as it is, without reading its plan or writing", async () => {
    access("admin");
    rows.takeoff_count_mark_proposals = [{ tenant_id: TENANT, answer_id: ANSWER, method: "label_text", mark_id: "m1", observation_id: "o1" },
      { tenant_id: TENANT, answer_id: ANSWER, method: "label_ocr", mark_id: "m2", observation_id: "o1" },
      { tenant_id: TENANT, answer_id: ANSWER, method: "vector", mark_id: "m3", observation_id: "o2" }];
    const response = await post({ answerId: ANSWER });
    expect((await response.json()).data).toEqual({ answerId: ANSWER, already: true, marks: 2, located: 1, unlocated: 1, unread: 0 });
    expect(readAttestedTakeoffPlan).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("counts an earlier locate from all its proposals, past one API page of them", async () => {
    access("admin");
    // 1,500 proposals on 1,200 marks, every one of observation o1 but the last 300, of o2: more than one read of 1,000.
    rows.takeoff_count_mark_proposals = Array.from({ length: 1500 }, (_, index) => ({ tenant_id: TENANT, answer_id: ANSWER,
      method: "label_text", mark_id: `m${index % 1200}`, observation_id: index < 1200 ? "o1" : "o2" }));
    const response = await post({ answerId: ANSWER });
    expect((await response.json()).data).toEqual({ answerId: ANSWER, already: true, marks: 1200, located: 2, unlocated: 0, unread: 0 });
    expect(readAttestedTakeoffPlan).not.toHaveBeenCalled();
  });

  it("refuses a poste not counted in pieces or without a unit, and an answer of another affaire is not found", async () => {
    access("admin");
    rows.takeoff_list_revision_entries[0].expected_unit = "ml";
    expect((await post({ answerId: ANSWER })).status).toBe(400);
    // Without a sealed unit, as the proof's button rule says (locatableObservations): not offered, refused alike.
    rows.takeoff_list_revision_entries[0].expected_unit = null;
    expect((await post({ answerId: ANSWER })).status).toBe(400);
    rows.takeoff_item_answers[0].project_id = "11111111-1111-4111-8111-111111111112";
    expect((await post({ answerId: ANSWER })).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("writes nothing when no cited term is on the plan", async () => {
    access("admin");
    reader.read.mockImplementation(async (page) => ({ ...sheet(page), texts: [] }));
    const response = await post({ answerId: ANSWER });
    expect((await response.json()).data).toEqual({ answerId: ANSWER, already: false, marks: 0, located: 0, unlocated: 2, unread: 0 });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("tells a page it could not read apart from terms not found", async () => {
    access("admin");
    reader.read.mockRejectedValue(new Error("extraction fictive trop longue"));
    const response = await post({ answerId: ANSWER });
    expect((await response.json()).data).toEqual({ answerId: ANSWER, already: false, marks: 0, located: 0, unlocated: 2, unread: 1 });
    expect(reader.close).toHaveBeenCalledTimes(1);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("answers the command's refusals with their own status and code", async () => {
    access("admin");
    for (const [code, status] of [["TAKEOFF_MARKS_ANSWER_REPLACED", 409], ["TAKEOFF_MARKS_ITEM_FOREIGN", 409],
      ["TAKEOFF_MARKS_OBSERVATION_FOREIGN", 409], ["TAKEOFF_MARKS_PLAN_SENT", 409], ["TAKEOFF_MARKS_INVALID", 400]] as const) {
      rpc.mockResolvedValueOnce({ data: null, error: { message: code, details: "", hint: "", code: "22023" } });
      const response = await post({ answerId: ANSWER });
      expect([response.status, (await response.json()).error?.code]).toEqual([status, code]);
    }
  });
});
