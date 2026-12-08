import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import {
  createSupabaseFake,
  M3_PLAN_SET_ID,
  M3_PROJECT_ID,
  M3_TENANT_ID,
  M3_USER_ID,
  M3_VERSION_ID,
  servedRows,
  type FakeQuery,
} from "@/lib/takeoff/metre-m3.test-utils";
import { buildPlanFileStoragePath } from "@/lib/takeoff/plan-file-display-name";
import {
  createEmptyTakeoffPreparation,
  createTakeoffPreparationSnapshot,
  takeoffPreparationSourceSchema,
} from "@/lib/takeoff/preparation";
import { roomOutlineCommandSchema } from "@/lib/takeoff/room-outline-contracts";
import { readRoomOutlineSheetForContext, runRoomOutlineCommand } from "@/lib/takeoff/room-outline-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import { extractVectorPage, VectorExtractionError } from "@/lib/takeoff/vectors/extraction";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { checkAttestedTakeoffPlan, readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import { proposeRoomOutlineBatch } from "@/lib/takeoff/vectors/room-outline-batch";
import { ROOM_OUTLINE_GROUP_ID } from "@/lib/takeoff/vectors/room-outlines";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", async (importOriginal) => ({
  // The review's save maps its row through the real column list.
  TAKEOFF_ITEMS_SELECT: (await importOriginal<typeof import("@/lib/takeoff/job-read-server")>()).TAKEOFF_ITEMS_SELECT,
  getAuthenticatedTakeoffContext: vi.fn(),
  getTakeoffJobDetailByIdOrThrow: vi.fn(),
}));
vi.mock("@/lib/takeoff/rules/plan-revisions-server", () => ({ readPlanRevisionSelection: vi.fn() }));
vi.mock("@/lib/takeoff/rules/recompute-server", () => ({ recomputeTakeoffRulesQuietly: vi.fn() }));
vi.mock("@/lib/takeoff/vectors/read-server", () => ({
  checkAttestedTakeoffPlan: vi.fn(),
  readAttestedTakeoffPlan: vi.fn(),
}));
vi.mock("@/lib/takeoff/vectors/room-outline-batch", () => ({ proposeRoomOutlineBatch: vi.fn() }));
vi.mock("@/lib/takeoff/vectors/extraction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/takeoff/vectors/extraction")>();
  return { ...actual, extractVectorPage: vi.fn() };
});

const JOB_ID = "aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa";
const PAGE_ID = "cccccccc-3333-4333-8333-cccccccccccc";
const FILE_ID = "bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb";
const EXISTING_ITEM = "dddddddd-4444-4444-8444-dddddddddddd";
const CREATED_ITEM = "eeeeeeee-5555-4555-8555-eeeeeeeeeeee";
const INTENT = "ffffffff-6666-4666-8666-ffffffffffff";
const ROOM_ITEM = "abababab-7777-4777-8777-abababababab";
const EDIT_INTENT = "cdcdcdcd-8888-4888-8888-cdcdcdcdcdcd";
const OTHER_PROJECT = "99999999-9999-4999-8999-999999999999";
/** Postgres serves microseconds: the token travels as read and the database compares it. */
const READ_AT = "2026-12-08T09:00:00.123456+00:00";
const ROOM_OUTLINE: Array<[number, number]> = [[4, 0], [9, 0], [9, 4], [4, 4]];
const BYTES = new TextEncoder().encode("%PDF-1.4 plan fictif");
const CONTENT_HASH = createHash("sha256").update(BYTES).digest("hex");
const FILE_PATH = buildPlanFileStoragePath({
  tenantId: M3_TENANT_ID,
  setId: M3_PLAN_SET_ID,
  fileId: FILE_ID,
  fileName: "A9.1-sols-fictif.pdf",
});

function sealedSnapshot() {
  const preparation = createEmptyTakeoffPreparation();
  preparation.objective = "extract_quantities";
  preparation.objective_confirmed = true;
  preparation.scope.inclusions = ["Sols"];
  preparation.scope.confirmed = true;
  preparation.conventions.unit = "m2";
  preparation.conventions.confirmed = true;
  preparation.destination.confirmed = true;
  preparation.sources = [
    takeoffPreparationSourceSchema.parse({
      document_id: FILE_ID,
      document_name: "A9.1-sols-fictif.pdf",
      kind: "plan",
      revision: "B",
      source_version: "fixture",
      pages: [1],
      active: true,
      confirmed: true,
      plan_set_id: M3_PLAN_SET_ID,
      file_path: FILE_PATH,
      content_hash: CONTENT_HASH,
    }),
  ];
  return createTakeoffPreparationSnapshot({
    preparation,
    confirmedBy: M3_USER_ID,
    confirmedAt: "2026-12-07T00:00:00.000Z",
    revision: 1,
  });
}

type ItemRow = {
  id: string;
  tenant_id: string;
  job_id: string;
  designation: string;
  quantity: number;
  unit: string;
  evidence: string | null;
  metadata: Record<string, unknown>;
  is_excluded: boolean;
  exclusion_reason: string | null;
  is_verified: boolean;
  verified_at: string | null;
  verified_by: string | null;
  updated_at: string;
  quantity_entry_category: string | null;
  quantity_reductions: unknown[];
};

type GeometryRow = {
  tenant_id: string;
  job_id: string;
  vector_page_id: string;
  takeoff_item_id: string;
  geometry: Record<string, unknown>;
  surface_deductions: unknown;
};

type RecordedWrite = {
  client: "service" | "user";
  table: string;
  payload: unknown;
  filters: Record<string, unknown>;
};

function surfaceGeometry(outline: ReadonlyArray<readonly [number, number]>, area: number, groups: string[]) {
  return {
    schema_version: 1,
    kind: "surface",
    network: null,
    material: null,
    dn: null,
    zone: "Z1",
    level: "RDC",
    groups,
    segments_m: [],
    polygon_m: outline.flat(),
    length_m: null,
    area_m2: area,
    transform: null,
  };
}

function roomItem(overrides: Partial<ItemRow> = {}): ItemRow {
  return {
    id: ROOM_ITEM,
    tenant_id: M3_TENANT_ID,
    job_id: JOB_ID,
    designation: "Bureau 102",
    quantity: 20,
    unit: "m2",
    evidence: "Contour de pièce validé sur le plan · Repère LVT-1 · Seuil",
    metadata: {
      source: "room_outline_proposal",
      source_document: { kind: "plan_file", plan_file_id: FILE_ID },
      vector_page_id: PAGE_ID,
      source_hash: "previous-hash",
      dossier_stamp: "previous-stamp",
      room_outline_intent: INTENT,
      room_outline_command_sha256: "a".repeat(64),
      finish_tag: "LVT-1",
      note: "Seuil",
      rule_inputs: { source: "vector", kind: "surface", model_quantity: 20, room: "Bureau 102" },
    },
    is_excluded: false,
    exclusion_reason: null,
    is_verified: false,
    verified_at: null,
    verified_by: null,
    updated_at: READ_AT,
    quantity_entry_category: null,
    quantity_reductions: [],
    ...overrides,
  };
}

function roomGeometry(overrides: Partial<GeometryRow> = {}): GeometryRow {
  return {
    tenant_id: M3_TENANT_ID,
    job_id: JOB_ID,
    vector_page_id: PAGE_ID,
    takeoff_item_id: ROOM_ITEM,
    geometry: surfaceGeometry(ROOM_OUTLINE, 20, [ROOM_OUTLINE_GROUP_ID]),
    surface_deductions: null,
    ...overrides,
  };
}

function zonedCalibration() {
  const pt = (m: number) => m / pointsToMetres(1, 100);
  return {
    denominator: 100,
    source: "Cote fictive",
    checks: [{
      id: "a".repeat(64),
      zone: [{ x: pt(0), y: pt(0) }, { x: pt(5), y: pt(5) }],
      calibration_line: [{ x: pt(0), y: pt(0) }, { x: pt(5), y: pt(0) }],
      check_line: [{ x: pt(0), y: pt(1) }, { x: pt(4), y: pt(1) }],
      expected: "10",
      unit: "m",
      comparison: { text: "10 m", value_m: 10, measured_m: 4, delta_m: 6, consistent: false, tolerance: 0.2, tolerance_rate: 0.02 },
    }],
  };
}

/** The digest the server records for a command: computed on the parsed command, like the server does. */
function digestOf(command: unknown) {
  return createHash("sha256").update(JSON.stringify(roomOutlineCommandSchema.parse(command))).digest("hex");
}

function makeHarness(options?: {
  role?: "admin" | "engineer" | "viewer";
  scaleStatus?: "verified" | "unverified";
  /** A calibrated sheet whose check contradicts the scale inside the zone 0–5 m × 0–5 m only. */
  zonedContradiction?: boolean;
  retained?: boolean;
  /** The saved rooms on the sheet besides the engine's « Bureau 101 » (none by default). */
  items?: ItemRow[];
  geometries?: GeometryRow[];
  itemWriteError?: { message: string; code?: string };
  /** The service role's item writes (1-based, in order) that fail with a database error. */
  failingServiceItemWrites?: number[];
  /** How many geometry writes fail before they land (the write after the item's). */
  geometryWriteFailures?: number;
  /** The review save's next answers, in order: a stale token (no row) or a database error. */
  reviewRefusals?: Array<"stale" | { message: string; code?: string }>;
}) {
  const scaleStatus = options?.scaleStatus ?? "verified";
  const reading = {
    schema_version: 1,
    reading_version: 20,
    mode: "layers",
    size_pt: [1190, 842],
    rotate: 0,
    location: { zone: "Z1", level: "RDC", source: "page_triage" },
    scale: {
      status: options?.zonedContradiction ? "calibrated" : scaleStatus,
      reason: null,
      denominator: 100,
      cartouche: null,
      format: { cartouche: "A3", page_mm: [420, 297], matches: true },
      cotes: [],
      calibration: options?.zonedContradiction ? zonedCalibration() : null,
    },
    legend: [],
    detection: 1,
    groups: [],
    groups_total: 0,
    labels: null,
    surfaces: [],
  };
  const items: ItemRow[] = (options?.items ?? []).map((item) => structuredClone(item));
  const geometries: GeometryRow[] = [
    {
      tenant_id: M3_TENANT_ID,
      job_id: JOB_ID,
      vector_page_id: PAGE_ID,
      takeoff_item_id: EXISTING_ITEM,
      geometry: surfaceGeometry([[0, 0], [4, 0], [4, 3], [0, 3]], 12, ["fill:mur"]),
      surface_deductions: null,
    },
    ...(options?.geometries ?? []).map((row) => structuredClone(row)),
  ];
  const writes: RecordedWrite[] = [];
  let geometryWriteFailures = options?.geometryWriteFailures ?? 0;
  let serviceItemWrites = 0;
  const reviewRefusals = [...(options?.reviewRefusals ?? [])];
  let clock = 0;
  const nextUpdatedAt = () => `2026-12-08T09:00:${String(++clock).padStart(2, "0")}.654321+00:00`;
  const filtersOf = (query: FakeQuery) => Object.fromEntries(query.filters.map((filter) => [filter.column, filter.value]));
  const single = (row: Record<string, unknown>, query: FakeQuery) => {
    const match = servedRows([row], query);
    return { data: (match.data as unknown[])[0] ?? null, error: null };
  };
  const itemOf = (id: string) => items.find((item) => item.id === id);

  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const service = createSupabaseFake({
    rpc: {
      read_takeoff_surface_dossier_stamp: () => ({ data: "dossier-stamp-1", error: null }),
      write_takeoff_room_outline: (args) => {
        rpcCalls.push({ fn: "write_takeoff_room_outline", args: args as Record<string, unknown> });
        return { data: { item_id: CREATED_ITEM, replayed: false }, error: null };
      },
    },
    tables: {
      // The service role's conditioned update, as PostgREST applies it: every eq filter must hold on the row.
      takeoff_items: (query) => {
        const filters = filtersOf(query);
        writes.push({ client: "service", table: "takeoff_items", payload: query.payload, filters });
        if (options?.itemWriteError) return { data: null, error: options.itemWriteError };
        if (options?.failingServiceItemWrites?.includes(++serviceItemWrites)) {
          return { data: null, error: { message: "canceling statement due to statement timeout" } };
        }
        const target = items.find((item) => query.filters.every((filter) => item[filter.column as keyof ItemRow] === filter.value));
        if (!target) return { data: [], error: null };
        Object.assign(target, query.payload, { updated_at: nextUpdatedAt() });
        return { data: [{ id: target.id, updated_at: target.updated_at }], error: null };
      },
      takeoff_item_geometries: (query) => {
        const filters = filtersOf(query);
        writes.push({ client: "service", table: "takeoff_item_geometries", payload: query.payload, filters });
        if (geometryWriteFailures > 0) {
          geometryWriteFailures -= 1;
          return { data: null, error: { message: "connection reset" } };
        }
        const target = geometries.find((row) => query.filters.every((filter) => row[filter.column as keyof GeometryRow] === filter.value));
        if (!target) return { data: [], error: null };
        Object.assign(target, query.payload);
        return { data: [{ takeoff_item_id: target.takeoff_item_id }], error: null };
      },
    },
  });
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);
  const userClient = createSupabaseFake({
    tables: {
      estimate_projects: (q) => single({ id: M3_PROJECT_ID, tenant_id: M3_TENANT_ID, user_id: M3_USER_ID, is_archived: false }, q),
      takeoff_jobs: (q) => single({ id: JOB_ID, tenant_id: M3_TENANT_ID, preparation_snapshot: sealedSnapshot() }, q),
      takeoff_vector_pages: (q) => single({
        id: PAGE_ID, tenant_id: M3_TENANT_ID, job_id: JOB_ID, plan_file_id: options?.retained === false ? null : FILE_ID,
        source_file_name: "A9.1-sols-fictif.pdf", source_page: 1, reading,
      }, q),
      takeoff_item_geometries: (q) => servedRows(geometries.map((row) => {
        const item = itemOf(row.takeoff_item_id);
        return {
          ...row,
          item: item ? { designation: item.designation, is_excluded: item.is_excluded } : { designation: "Bureau 101", is_excluded: false },
        };
      }), q),
      takeoff_items: (q) => {
        if (q.operation !== "select") throw new Error("The caller's client writes items only through the review's save.");
        const match = servedRows(items, q);
        return { data: (match.data as unknown[])[0] ?? null, error: null };
      },
    },
    rpc: {
      // update_takeoff_item_for_review: records its fields and the token it was given; applies them to the row as read
      // (its updated_at) and moves the token, or answers nothing.
      update_takeoff_item_for_review: (args) => {
        const input = args as { p_item_id: string; p_expected_updated_at: string; p_fields: Record<string, unknown> };
        writes.push({ client: "user", table: "takeoff_items", payload: input.p_fields, filters: { id: input.p_item_id, updated_at: input.p_expected_updated_at } });
        const refusal = reviewRefusals.shift();
        if (refusal === "stale") return { data: [], error: null };
        if (refusal) return { data: null, error: refusal };
        const target = itemOf(input.p_item_id);
        if (!target || target.updated_at !== input.p_expected_updated_at) return { data: [], error: null };
        Object.assign(target, input.p_fields, { updated_at: nextUpdatedAt() });
        return { data: [{ ...target }], error: null };
      },
    },
  });
  const context = {
    supabase: userClient.client,
    tenantId: M3_TENANT_ID,
    userId: M3_USER_ID,
    tenantRole: options?.role ?? "engineer",
  };
  return { context, rpcCalls, writes, items, geometries, service, userClient };
}

/** A sheet holding one saved room (« Bureau 102 », 20 m²) besides the engine's « Bureau 101 ». */
function roomHarness(input: { item?: Partial<ItemRow>; geometry?: Partial<GeometryRow> } & Parameters<typeof makeHarness>[0] = {}) {
  const { item, geometry, ...options } = input;
  return makeHarness({ items: [roomItem(item)], geometries: [roomGeometry(geometry)], ...options });
}

function updateCommand(fields: Record<string, unknown>) {
  return {
    action: "update",
    page_id: PAGE_ID,
    item_id: ROOM_ITEM,
    intent: EDIT_INTENT,
    expected_updated_at: READ_AT,
    ...fields,
  };
}

function removeCommand(fields: Record<string, unknown> = {}) {
  return {
    action: "remove",
    page_id: PAGE_ID,
    item_id: ROOM_ITEM,
    intent: EDIT_INTENT,
    expected_updated_at: READ_AT,
    ...fields,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValue({
    id: JOB_ID,
    tenant_id: M3_TENANT_ID,
    project_id: M3_PROJECT_ID,
    plan_set_id: M3_PLAN_SET_ID,
    estimate_version_id: M3_VERSION_ID,
    status: "completed",
    level: "C",
  } as never);
  vi.mocked(readPlanRevisionSelection).mockResolvedValue(() => []);
  vi.mocked(checkAttestedTakeoffPlan).mockResolvedValue({
    ok: true,
    filePath: FILE_PATH,
    contentHash: CONTENT_HASH,
    generation: "1",
  });
  vi.mocked(readAttestedTakeoffPlan).mockResolvedValue(BYTES.buffer);
  vi.mocked(recomputeTakeoffRulesQuietly).mockResolvedValue(undefined as never);
});

describe("room-outline-server", () => {
  it("reads the editable sheet summary with dimensions, scale and existing surfaces", async () => {
    const { context } = makeHarness();
    const info = await readRoomOutlineSheetForContext(context as never, JOB_ID, PAGE_ID, M3_PROJECT_ID);
    expect(info).toMatchObject({
      job_id: JOB_ID,
      feuille: PAGE_ID,
      plan: "A9.1-sols-fictif.pdf",
      page: 1,
      revision: "B",
      echelle: "1/100",
      surfaces_total: 1,
    });
    expect(info.surfaces[0]).toMatchObject({
      id: EXISTING_ITEM,
      designation: "Bureau 101",
      surface_m2: 12,
      bounds_m: [0, 0, 4, 3],
    });
  });

  it("proposes a room outline from a seed point without writing to the database", async () => {
    const { context, rpcCalls } = makeHarness();
    const pt = (m: number) => m / pointsToMetres(1, 100);
    vi.mocked(extractVectorPage).mockResolvedValue({
      page: 1,
      pages: 1,
      width: 1190,
      height: 842,
      userUnit: 1,
      rotate: 0,
      layers: [{ id: "L1", name: "Sols", visible: true }],
      groups: [{ layer: "L1", color: "#000000", width: 1, dash: null }],
      points: Float32Array.from([pt(4), pt(0), pt(9), pt(0), pt(9), pt(4), pt(4), pt(4), pt(4), pt(0)]),
      paths: [{ group: 0, start: 0, count: 5, closed: true }],
      texts: [],
      counts: { operators: 0, strokePaths: 1, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
      timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
      memory: { max_rss_kb: 0, heap_used_mb: 0 },
    });

    const result = await runRoomOutlineCommand(context as never, JOB_ID, {
      action: "propose",
      page_id: PAGE_ID,
      point: [6, 2],
    });
    expect(result).toMatchObject({
      action: "propose",
      area_m2: 20,
      overlap_m2: 0,
      overlaps: [],
    });
    expect(rpcCalls).toHaveLength(0);
  });

  it("validates explicit polygon proposals and reports overlaps without saving", async () => {
    const { context, rpcCalls } = makeHarness();
    const result = await runRoomOutlineCommand(context as never, JOB_ID, {
      action: "propose",
      page_id: PAGE_ID,
      outline: [[3, 0], [7, 0], [7, 3], [3, 3]],
    });
    expect(result).toMatchObject({
      action: "propose",
      area_m2: 12,
      overlap_m2: 3,
      overlaps: [{ item_id: EXISTING_ITEM, designation: "Bureau 101", overlap_m2: 3 }],
    });
    expect(rpcCalls).toHaveLength(0);
  });

  it("persists an explicitly validated room outline via write_takeoff_room_outline and refreshes rules", async () => {
    const { context, rpcCalls } = makeHarness();
    const result = await runRoomOutlineCommand(context as never, JOB_ID, {
      action: "save",
      page_id: PAGE_ID,
      intent: INTENT,
      designation: "Bureau 102",
      finish_tag: "LVT-1",
      note: "Transition porte à vérifier",
      outline: [[4, 0], [9, 0], [9, 4], [4, 4]],
    });
    expect(result).toMatchObject({
      action: "saved",
      item_id: CREATED_ITEM,
      page_id: PAGE_ID,
      designation: "Bureau 102",
      finish_tag: "LVT-1",
      area_m2: 20,
      overlap_m2: 0,
      replayed: false,
    });
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0]!.args).toMatchObject({
      p_tenant_id: M3_TENANT_ID,
      p_job_id: JOB_ID,
      p_page_id: PAGE_ID,
      p_actor_id: M3_USER_ID,
      p_intent: INTENT,
      p_designation: "Bureau 102",
      p_area_m2: 20,
      p_metadata: {
        source_document: {
          kind: "plan_file",
          plan_file_id: FILE_ID,
        },
        rule_inputs: {
          source: "vector",
          kind: "surface",
          network: null,
          material: null,
          dn: null,
          model_quantity: 20,
          room: "Bureau 102",
          printed_m2: null,
        },
        finish_tag: "LVT-1",
        note: "Transition porte à vérifier",
      },
    });
    expect(recomputeTakeoffRulesQuietly).toHaveBeenCalledOnce();
  });

  it("refuses unverified scales, viewer roles, and cross-project calls", async () => {
    const unverified = makeHarness({ scaleStatus: "unverified" });
    await expect(
      runRoomOutlineCommand(unverified.context as never, JOB_ID, {
        action: "propose",
        page_id: PAGE_ID,
        outline: [[4, 0], [9, 0], [9, 4], [4, 4]],
      }),
    ).rejects.toMatchObject({ status: 409 });

    const viewer = makeHarness({ role: "viewer" });
    await expect(
      runRoomOutlineCommand(viewer.context as never, JOB_ID, {
        action: "propose",
        page_id: PAGE_ID,
        outline: [[4, 0], [9, 0], [9, 4], [4, 4]],
      }),
    ).rejects.toMatchObject({ status: 403 });

    const wrongProject = makeHarness();
    await expect(
      readRoomOutlineSheetForContext(
        wrongProject.context as never,
        JOB_ID,
        PAGE_ID,
        "99999999-9999-4999-8999-999999999999",
      ),
    ).rejects.toMatchObject({ status: 403 });
  });
});

const BATCH_EXTRACTION = {
  page: 1,
  pages: 1,
  width: 1190,
  height: 842,
  userUnit: 1,
  rotate: 0,
  layers: [],
  groups: [],
  points: new Float32Array(),
  paths: [],
  texts: [],
  counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
  timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
  memory: { max_rss_kb: 0, heap_used_mb: 0 },
};

describe("room-outline-server propose_batch", () => {
  it("returns the engine's draft rooms with the sheet's surfaces, the limit and the zoned-scale check, writing nothing", async () => {
    const { context, writes, service, userClient } = roomHarness();
    vi.mocked(extractVectorPage).mockResolvedValue(BATCH_EXTRACTION as never);
    vi.mocked(proposeRoomOutlineBatch).mockReturnValue({
      candidates: [
        { outline: [[10, 0], [14, 0], [14, 5], [10, 5]], area_m2: 20, designation: "Salle 3", finish_tag: "LVT-2", overlaps: [], overlap_m2: 0 },
        // Malformed (two vertices): dropped rather than failing the sheet.
        { outline: [[0, 0], [1, 1]], area_m2: 1, designation: null, finish_tag: null, overlaps: [], overlap_m2: 0 },
      ],
      total: 7,
      truncated: true,
    });

    const result = await runRoomOutlineCommand(context as never, JOB_ID, { action: "propose_batch", page_id: PAGE_ID, limit: 5 });

    expect(result).toEqual({
      action: "propose_batch",
      candidates: [
        { outline: [[10, 0], [14, 0], [14, 5], [10, 5]], area_m2: 20, designation: "Salle 3", finish_tag: "LVT-2", overlaps: [], overlap_m2: 0 },
      ],
      // The engine counted the malformed candidate among its 7: it is dropped from the total too.
      total: 6,
      truncated: true,
    });
    const [extraction, denominator, bounds, existing, options] = vi.mocked(proposeRoomOutlineBatch).mock.calls[0]!;
    expect(extraction).toBe(BATCH_EXTRACTION);
    expect(denominator).toBe(100);
    expect(bounds).toEqual([Math.round(pointsToMetres(1190, 100) * 1000) / 1000, Math.round(pointsToMetres(842, 100) * 1000) / 1000]);
    expect(existing.map((surface) => surface.itemId).sort()).toEqual([EXISTING_ITEM, ROOM_ITEM].sort());
    expect(options?.limit).toBe(5);
    expect(options?.accept?.([[10, 0], [14, 0], [14, 5], [10, 5]])).toBe(true);
    expect(writes).toHaveLength(0);
    expect(service.rpcCalls).toHaveLength(0);
    expect(userClient.rpcCalls).toHaveLength(0);
    expect([...service.queries, ...userClient.queries].filter((query) => query.operation !== "select")).toHaveLength(0);
  });

  it("applies the zoned-scale check through accept: an outline over a contradicted zone is refused", async () => {
    const { context } = roomHarness({ zonedContradiction: true });
    vi.mocked(extractVectorPage).mockResolvedValue(BATCH_EXTRACTION as never);
    vi.mocked(proposeRoomOutlineBatch).mockReturnValue({ candidates: [], total: 0, truncated: false });
    await runRoomOutlineCommand(context as never, JOB_ID, { action: "propose_batch", page_id: PAGE_ID });
    const options = vi.mocked(proposeRoomOutlineBatch).mock.calls[0]![4];
    expect(options?.limit).toBeUndefined();
    expect(options?.accept?.([[1, 1], [4, 1], [4, 4], [1, 4]])).toBe(false);
    expect(options?.accept?.([[10, 8], [14, 8], [14, 11], [10, 11]])).toBe(true);
  });

  it("answers an empty list when the sheet's vectors cannot be read", async () => {
    const { context, writes } = roomHarness();
    vi.mocked(extractVectorPage).mockRejectedValue(new VectorExtractionError("failed", "PDF illisible"));
    const result = await runRoomOutlineCommand(context as never, JOB_ID, { action: "propose_batch", page_id: PAGE_ID });
    expect(result).toEqual({ action: "propose_batch", candidates: [], total: 0, truncated: false });
    expect(proposeRoomOutlineBatch).not.toHaveBeenCalled();
    expect(writes).toHaveLength(0);
  });
});

const NEW_OUTLINE: Array<[number, number]> = [[3, 0], [9, 0], [9, 4], [3, 4]];
const OTHER_INTENT = "12121212-9999-4999-8999-121212121212";
const STORED_EVIDENCE = "Contour de pièce validé sur le plan · Repère LVT-1 · Seuil";
const BASE_CONTENT = { designation: "Bureau 102", quantity: 20, evidence: STORED_EVIDENCE };
/** The token the fakes hand out on their n-th write. */
const tokenAt = (n: number) => `2026-12-08T09:00:${String(n).padStart(2, "0")}.654321+00:00`;

/** A room whose metadata records an edit by EDIT_INTENT: its digest, content before and after, target outline. */
function recordedEditMetadata(
  command: unknown,
  record: { target?: typeof BASE_CONTENT; polygon?: Array<[number, number]> } = {},
) {
  return {
    ...roomItem().metadata,
    room_outline_edit_intent: EDIT_INTENT,
    room_outline_edit_command_sha256: digestOf(command),
    room_outline_edit_base: BASE_CONTENT,
    room_outline_edit_target: record.target ?? BASE_CONTENT,
    ...(record.polygon ? { room_outline_edit_polygon_m: record.polygon.flat() } : {}),
  };
}

function payloadOf(write: RecordedWrite | undefined) {
  return write!.payload as Record<string, unknown>;
}

describe("room-outline-server update", () => {
  it("writes the labels as metadata with the service role, then the name and evidence through the review's save", async () => {
    const harness = roomHarness();
    const command = updateCommand({ designation: "Bureau 104", finish_tag: "LVT-3", note: "Plinthes à reprendre" });
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, command);

    expect(harness.writes.map((write) => `${write.client}:${write.table}`)).toEqual(["service:takeoff_items", "user:takeoff_items"]);
    const [metadataWrite, reviewWrite] = harness.writes;
    expect(metadataWrite).toMatchObject({
      filters: { id: ROOM_ITEM, tenant_id: M3_TENANT_ID, job_id: JOB_ID, updated_at: READ_AT, is_excluded: false },
    });
    // The service role writes nothing the audit journals or the price reads.
    expect(Object.keys(payloadOf(metadataWrite))).toEqual(["metadata"]);
    for (const column of ["designation", "quantity", "evidence", "is_verified", "rules_stale", "rules_stale_at"]) {
      expect(payloadOf(metadataWrite)).not.toHaveProperty(column);
    }
    const metadata = payloadOf(metadataWrite).metadata as Record<string, unknown>;
    expect(metadata).toMatchObject({
      source: "room_outline_proposal",
      source_hash: "previous-hash",
      dossier_stamp: "previous-stamp",
      finish_tag: "LVT-3",
      note: "Plinthes à reprendre",
      rule_inputs: { source: "vector", kind: "surface", model_quantity: 20, room: "Bureau 104" },
      room_outline_edit_intent: EDIT_INTENT,
      room_outline_edit_command_sha256: digestOf(command),
      room_outline_edit_actor: M3_USER_ID,
      room_outline_edit_base: BASE_CONTENT,
      room_outline_edit_target: {
        designation: "Bureau 104",
        quantity: 20,
        evidence: "Contour de pièce validé sur le plan · Repère LVT-3 · Plinthes à reprendre",
      },
    });
    expect(metadata).not.toHaveProperty("room_outline_edit_polygon_m");
    expect(typeof metadata.room_outline_edited_at).toBe("string");

    expect(reviewWrite!.filters).toEqual({ id: ROOM_ITEM, updated_at: tokenAt(1) });
    expect(Object.keys(payloadOf(reviewWrite)).sort()).toEqual(["designation", "evidence", "updated_at"]);
    expect(payloadOf(reviewWrite)).toMatchObject({
      designation: "Bureau 104",
      evidence: "Contour de pièce validé sur le plan · Repère LVT-3 · Plinthes à reprendre",
    });
    expect(harness.userClient.rpcCalls[0]).toMatchObject({
      fn: "update_takeoff_item_for_review",
      args: { p_tenant_id: M3_TENANT_ID, p_job_id: JOB_ID, p_item_id: ROOM_ITEM, p_expected_updated_at: tokenAt(1) },
    });
    expect(result).toMatchObject({
      action: "updated",
      item_id: ROOM_ITEM,
      page_id: PAGE_ID,
      designation: "Bureau 104",
      finish_tag: "LVT-3",
      note: "Plinthes à reprendre",
      area_m2: 20,
      overlaps: [],
      overlap_m2: 0,
      updated_at: tokenAt(2),
      replayed: false,
    });
    expect(harness.items[0]!.updated_at).toBe(tokenAt(2));
    expect(result).toHaveProperty("geometry.polygon_m", ROOM_OUTLINE.flat());
    expect(recomputeTakeoffRulesQuietly).toHaveBeenCalledWith(expect.objectContaining({ context: "room_outline_updated" }));
  });

  it("replaces the outline: metadata with the measure pending, the area through the review's save, the geometry, then the measure promoted", async () => {
    const harness = roomHarness({ item: { is_verified: true, verified_at: READ_AT, verified_by: M3_USER_ID } });
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline: NEW_OUTLINE }));

    expect(harness.writes.map((write) => `${write.client}:${write.table}`)).toEqual([
      "service:takeoff_items",
      "user:takeoff_items",
      "service:takeoff_item_geometries",
      "service:takeoff_items",
    ]);
    const [metadataWrite, reviewWrite, geometryWrite, promotionWrite] = harness.writes;
    expect(Object.keys(payloadOf(metadataWrite))).toEqual(["metadata"]);
    // Until the quantity and the geometry carry the new area, nothing priced reads it: no rule inputs, old hash and stamp.
    const opening = payloadOf(metadataWrite).metadata as Record<string, unknown>;
    expect(opening).not.toHaveProperty("rule_inputs");
    expect(opening).toMatchObject({
      source_hash: "previous-hash",
      dossier_stamp: "previous-stamp",
      finish_tag: "LVT-1",
      note: "Seuil",
      room_outline_edit_base: BASE_CONTENT,
      room_outline_edit_target: { ...BASE_CONTENT, quantity: 24 },
      room_outline_edit_polygon_m: NEW_OUTLINE.flat(),
      room_outline_edit_pending: {
        rule_inputs: { model_quantity: 24, room: "Bureau 102" },
        source_hash: CONTENT_HASH,
        dossier_stamp: "dossier-stamp-1",
        previous_rule_inputs: roomItem().metadata.rule_inputs,
        previous_source_hash: "previous-hash",
        previous_dossier_stamp: "previous-stamp",
      },
    });
    // Only the quantity changes; the database withdraws the acceptance itself, so no verification column is sent.
    expect(reviewWrite!.filters).toMatchObject({ updated_at: tokenAt(1) });
    expect(Object.keys(payloadOf(reviewWrite)).sort()).toEqual(["quantity", "updated_at"]);
    expect(payloadOf(reviewWrite).quantity).toBe(24);
    expect(geometryWrite).toMatchObject({
      filters: { takeoff_item_id: ROOM_ITEM, tenant_id: M3_TENANT_ID, job_id: JOB_ID, vector_page_id: PAGE_ID },
      payload: { geometry: { kind: "surface", groups: [ROOM_OUTLINE_GROUP_ID], polygon_m: NEW_OUTLINE.flat(), area_m2: 24 } },
    });
    expect(promotionWrite!.filters).toMatchObject({ updated_at: tokenAt(2), is_excluded: false });
    expect(Object.keys(payloadOf(promotionWrite))).toEqual(["metadata"]);
    const promoted = payloadOf(promotionWrite).metadata as Record<string, unknown>;
    expect(promoted).not.toHaveProperty("room_outline_edit_pending");
    expect(promoted).toMatchObject({
      rule_inputs: { model_quantity: 24, room: "Bureau 102" },
      source_hash: CONTENT_HASH,
      dossier_stamp: "dossier-stamp-1",
    });
    // Overlaps are measured against the other surfaces only (never the room itself).
    expect(result).toMatchObject({
      action: "updated",
      area_m2: 24,
      overlap_m2: 3,
      overlaps: [{ item_id: EXISTING_ITEM, designation: "Bureau 101", overlap_m2: 3 }],
      updated_at: tokenAt(3),
      replayed: false,
    });
    expect(checkAttestedTakeoffPlan).toHaveBeenCalledOnce();
    expect(recomputeTakeoffRulesQuietly).toHaveBeenCalledOnce();
  });

  it("clears the finish tag with null and keeps the note", async () => {
    const harness = roomHarness();
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ finish_tag: null }));
    const metadata = payloadOf(harness.writes[0]).metadata as Record<string, unknown>;
    expect(metadata).not.toHaveProperty("finish_tag");
    expect(metadata.note).toBe("Seuil");
    expect(metadata.rule_inputs).toEqual(roomItem().metadata.rule_inputs);
    expect(Object.keys(payloadOf(harness.writes[1])).sort()).toEqual(["evidence", "updated_at"]);
    expect(payloadOf(harness.writes[1]).evidence).toBe("Contour de pièce validé sur le plan · Seuil");
    expect(result).toMatchObject({ finish_tag: null, note: "Seuil" });
  });

  it("renames without rewriting an evidence the review edited nor the measured rule inputs", async () => {
    const harness = roomHarness({
      item: { is_verified: true, verified_at: READ_AT, verified_by: M3_USER_ID, evidence: "Relevé contrôlé sur place" },
    });
    await runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ designation: "Bureau 105" }));
    expect((payloadOf(harness.writes[0]).metadata as Record<string, unknown>).rule_inputs).toMatchObject({ model_quantity: 20, room: "Bureau 105" });
    expect(Object.keys(payloadOf(harness.writes[1])).sort()).toEqual(["designation", "updated_at"]);
    expect(harness.writes[1]).toMatchObject({ client: "user", payload: { designation: "Bureau 105" } });
  });

  it("answers an outline sent back as stored from the row, writing nothing", async () => {
    const harness = roomHarness();
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline: ROOM_OUTLINE }));
    expect(harness.writes).toHaveLength(0);
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
    expect(result).toMatchObject({ action: "updated", area_m2: 20, designation: "Bureau 102", updated_at: READ_AT, replayed: false });
  });

  it("refuses a request that changes nothing", async () => {
    const harness = roomHarness();
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({}))).rejects.toMatchObject({ status: 422 });
    expect(harness.writes).toHaveLength(0);
  });

  it("refuses an outline over a zone where the scale is contradicted", async () => {
    const harness = roomHarness({ zonedContradiction: true });
    await expect(
      runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline: NEW_OUTLINE })),
    ).rejects.toMatchObject({ status: 409, message: "L’échelle de cette zone est à revoir avant d’enregistrer la pièce." });
    expect(harness.writes).toHaveLength(0);
  });

  it("leaves the token comparison to the database and writes nothing more after a stale token", async () => {
    const harness = roomHarness({ item: { updated_at: "2026-12-08T09:00:00.999999+00:00" } });
    await expect(
      runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline: NEW_OUTLINE })),
    ).rejects.toMatchObject({ status: 409, message: "La pièce a changé depuis sa lecture. Rechargez le plan." });
    expect(harness.writes.map((write) => `${write.client}:${write.table}`)).toEqual(["service:takeoff_items"]);
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
  });

  it("replays a completed request without writing", async () => {
    const command = updateCommand({ designation: "Bureau 104" });
    const harness = roomHarness({
      item: {
        designation: "Bureau 104",
        updated_at: "2026-12-08T09:00:05.000001+00:00",
        metadata: recordedEditMetadata(command, { target: { ...BASE_CONTENT, designation: "Bureau 104" } }),
      },
    });
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, command);
    expect(result).toMatchObject({
      action: "updated",
      designation: "Bureau 104",
      finish_tag: "LVT-1",
      note: "Seuil",
      area_m2: 20,
      updated_at: "2026-12-08T09:00:05.000001+00:00",
      replayed: true,
    });
    expect(harness.writes).toHaveLength(0);
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
  });

  it("answers 409 when the review's save refuses the content, writes no geometry, and completes both on replay", async () => {
    const harness = roomHarness({ reviewRefusals: ["stale"] });
    const command = updateCommand({ outline: NEW_OUTLINE });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({
      status: 409,
      message: "La pièce a changé depuis sa lecture. Rechargez le plan.",
    });
    expect(harness.writes.map((write) => `${write.client}:${write.table}`)).toEqual(["service:takeoff_items", "user:takeoff_items"]);
    expect(harness.items[0]).toMatchObject({ quantity: 20, updated_at: tokenAt(1) });
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();

    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, command);
    expect(harness.writes.slice(2).map((write) => `${write.client}:${write.table}`)).toEqual([
      "user:takeoff_items",
      "service:takeoff_item_geometries",
      "service:takeoff_items",
    ]);
    expect(harness.writes[2]).toMatchObject({ filters: { updated_at: tokenAt(1) }, payload: { quantity: 24 } });
    expect(harness.writes[4]).toMatchObject({ filters: { updated_at: tokenAt(2) } });
    expect(harness.items[0]).toMatchObject({ quantity: 24, metadata: { rule_inputs: { model_quantity: 24 }, source_hash: CONTENT_HASH } });
    expect(harness.items[0]!.metadata).not.toHaveProperty("room_outline_edit_pending");
    expect(harness.geometries.find((row) => row.takeoff_item_id === ROOM_ITEM)!.geometry).toMatchObject({ polygon_m: NEW_OUTLINE.flat(), area_m2: 24 });
    expect(result).toMatchObject({ replayed: true, area_m2: 24, updated_at: tokenAt(3), geometry: { polygon_m: NEW_OUTLINE.flat() } });
    expect(recomputeTakeoffRulesQuietly).toHaveBeenCalledOnce();
  });

  it("refuses a replay when the line holds neither the content before the edit nor the one it wanted, writing nothing", async () => {
    const command = updateCommand({ designation: "Bureau 104" });
    const harness = roomHarness({
      item: {
        designation: "Bureau 999",
        updated_at: tokenAt(4),
        metadata: recordedEditMetadata(command, { target: { ...BASE_CONTENT, designation: "Bureau 104" } }),
      },
    });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({
      status: 409,
      message: "La pièce a changé depuis cette demande. Rechargez le plan.",
    });
    expect(harness.writes).toHaveLength(0);
  });

  it("refuses a replay that would write the area on a line whose unit changed since", async () => {
    const command = updateCommand({ outline: NEW_OUTLINE });
    const harness = roomHarness({
      item: {
        unit: "ml",
        metadata: recordedEditMetadata(command, { target: { ...BASE_CONTENT, quantity: 24 }, polygon: NEW_OUTLINE }),
      },
    });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({
      status: 409,
      message: "La pièce a changé depuis cette demande. Rechargez le plan.",
    });
    expect(harness.writes).toHaveLength(0);
  });

  it("asks to send the request again when the geometry write fails, and completes it on replay", async () => {
    const harness = roomHarness({ geometryWriteFailures: 1 });
    const command = updateCommand({ outline: NEW_OUTLINE });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({ status: 503, retryable: true });
    expect(harness.writes.map((write) => `${write.client}:${write.table}`)).toEqual([
      "service:takeoff_items",
      "user:takeoff_items",
      "service:takeoff_item_geometries",
    ]);
    expect(harness.items[0]).toMatchObject({ quantity: 24 });

    expect(harness.items[0]!.metadata).not.toHaveProperty("rule_inputs");

    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, command);
    expect(harness.writes.slice(3)).toMatchObject([
      { client: "service", table: "takeoff_item_geometries", payload: { geometry: { polygon_m: NEW_OUTLINE.flat(), area_m2: 24 } } },
      { client: "service", table: "takeoff_items", filters: { updated_at: tokenAt(2) } },
    ]);
    expect(harness.items[0]!.metadata).toMatchObject({ rule_inputs: { model_quantity: 24 }, dossier_stamp: "dossier-stamp-1" });
    expect(result).toMatchObject({ replayed: true, area_m2: 24, updated_at: tokenAt(3), geometry: { polygon_m: NEW_OUTLINE.flat() } });
    expect(recomputeTakeoffRulesQuietly).toHaveBeenCalledOnce();
  });

  it("answers 503 when the content save fails, leaves the line without rule inputs, and completes every write on replay", async () => {
    const harness = roomHarness({ reviewRefusals: [{ message: "canceling statement due to statement timeout" }] });
    const command = updateCommand({ outline: NEW_OUTLINE });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({
      status: 503,
      retryable: true,
      message: expect.stringContaining("Renvoyez la même demande"),
    });
    expect(harness.writes.map((write) => `${write.client}:${write.table}`)).toEqual(["service:takeoff_items", "user:takeoff_items"]);
    // The priced figure stays the stored quantity: no rule inputs carry the new area.
    expect(harness.items[0]).toMatchObject({ quantity: 20, metadata: { source_hash: "previous-hash" } });
    expect(harness.items[0]!.metadata).not.toHaveProperty("rule_inputs");

    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, command);
    expect(harness.writes.slice(2).map((write) => `${write.client}:${write.table}`)).toEqual([
      "user:takeoff_items",
      "service:takeoff_item_geometries",
      "service:takeoff_items",
    ]);
    expect(harness.items[0]).toMatchObject({
      quantity: 24,
      metadata: { rule_inputs: { model_quantity: 24 }, source_hash: CONTENT_HASH, dossier_stamp: "dossier-stamp-1" },
    });
    expect(harness.items[0]!.metadata).not.toHaveProperty("room_outline_edit_pending");
    expect(result).toMatchObject({ replayed: true, area_m2: 24, updated_at: tokenAt(3) });
  });

  it("restores the previous measure in the write 1 of another gesture when the content save never landed", async () => {
    const harness = roomHarness({ reviewRefusals: [{ message: "canceling statement due to statement timeout" }] });
    await expect(
      runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline: NEW_OUTLINE })),
    ).rejects.toMatchObject({ status: 503 });

    const result = await runRoomOutlineCommand(
      harness.context as never,
      JOB_ID,
      updateCommand({ intent: OTHER_INTENT, expected_updated_at: tokenAt(1), designation: "Bureau 104" }),
    );
    expect(harness.writes.slice(2).map((write) => `${write.client}:${write.table}`)).toEqual([
      "service:takeoff_items",
      "user:takeoff_items",
    ]);
    const metadata = payloadOf(harness.writes[2]).metadata as Record<string, unknown>;
    expect(metadata).not.toHaveProperty("room_outline_edit_pending");
    expect(metadata).not.toHaveProperty("room_outline_edit_polygon_m");
    expect(metadata).toMatchObject({
      rule_inputs: { model_quantity: 20, room: "Bureau 104" },
      source_hash: "previous-hash",
      dossier_stamp: "previous-stamp",
    });
    expect(Object.keys(payloadOf(harness.writes[3])).sort()).toEqual(["designation", "updated_at"]);
    expect(harness.geometries.find((row) => row.takeoff_item_id === ROOM_ITEM)!.geometry).toMatchObject({ polygon_m: ROOM_OUTLINE.flat() });
    expect(result).toMatchObject({ replayed: false, area_m2: 20, designation: "Bureau 104" });
  });

  it("answers 503 when the measure's promotion fails after the geometry, and promotes it on replay", async () => {
    const harness = roomHarness({ failingServiceItemWrites: [2] });
    const command = updateCommand({ outline: NEW_OUTLINE });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({ status: 503, retryable: true });
    expect(harness.items[0]).toMatchObject({ quantity: 24, metadata: { room_outline_edit_pending: { source_hash: CONTENT_HASH } } });
    expect(harness.geometries.find((row) => row.takeoff_item_id === ROOM_ITEM)!.geometry).toMatchObject({ polygon_m: NEW_OUTLINE.flat() });

    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, command);
    expect(harness.writes.slice(4)).toMatchObject([{ client: "service", table: "takeoff_items", filters: { updated_at: tokenAt(2) } }]);
    expect(harness.items[0]!.metadata).toMatchObject({ rule_inputs: { model_quantity: 24 }, source_hash: CONTENT_HASH });
    expect(harness.items[0]!.metadata).not.toHaveProperty("room_outline_edit_pending");
    expect(result).toMatchObject({ replayed: true, updated_at: tokenAt(3) });
    expect(recomputeTakeoffRulesQuietly).toHaveBeenCalledOnce();
  });

  it("promotes a measure left pending in the write 1 of another gesture", async () => {
    const harness = roomHarness({ failingServiceItemWrites: [2] });
    await expect(
      runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline: NEW_OUTLINE })),
    ).rejects.toMatchObject({ status: 503 });

    await runRoomOutlineCommand(
      harness.context as never,
      JOB_ID,
      updateCommand({ intent: OTHER_INTENT, expected_updated_at: tokenAt(2), designation: "Bureau 104" }),
    );
    expect(harness.writes.slice(4).map((write) => `${write.client}:${write.table}`)).toEqual([
      "service:takeoff_items",
      "user:takeoff_items",
    ]);
    const metadata = payloadOf(harness.writes[4]).metadata as Record<string, unknown>;
    expect(metadata).not.toHaveProperty("room_outline_edit_pending");
    expect(metadata).toMatchObject({
      rule_inputs: { model_quantity: 24, room: "Bureau 104" },
      source_hash: CONTENT_HASH,
      dossier_stamp: "dossier-stamp-1",
    });
  });

  it("refuses a replay whose changed fields mix the content before and after the edit, writing nothing", async () => {
    const command = updateCommand({ designation: "Bureau 104", outline: NEW_OUTLINE });
    const harness = roomHarness({
      item: {
        // The name holds the edit's target, the quantity is back at its base: a later edit came in between.
        designation: "Bureau 104",
        metadata: recordedEditMetadata(command, {
          target: { ...BASE_CONTENT, designation: "Bureau 104", quantity: 24 },
          polygon: NEW_OUTLINE,
        }),
      },
    });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({
      status: 409,
      message: "La pièce a changé depuis cette demande. Rechargez le plan.",
    });
    expect(harness.writes).toHaveLength(0);
  });

  it("refuses a replay when a field the edit left alone has changed since", async () => {
    const command = updateCommand({ designation: "Bureau 104" });
    const harness = roomHarness({
      item: {
        designation: "Bureau 104",
        evidence: "Relevé contrôlé sur place",
        metadata: recordedEditMetadata(command, { target: { ...BASE_CONTENT, designation: "Bureau 104" } }),
      },
    });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({
      status: 409,
      message: "La pièce a changé depuis cette demande. Rechargez le plan.",
    });
    expect(harness.writes).toHaveLength(0);
  });

  it("completes an unfinished outline before another gesture renames the room", async () => {
    const harness = roomHarness({
      item: {
        quantity: 24,
        metadata: recordedEditMetadata(updateCommand({ outline: NEW_OUTLINE }), {
          target: { ...BASE_CONTENT, quantity: 24 },
          polygon: NEW_OUTLINE,
        }),
      },
    });
    const result = await runRoomOutlineCommand(
      harness.context as never,
      JOB_ID,
      updateCommand({ intent: OTHER_INTENT, designation: "Bureau 104" }),
    );
    expect(harness.writes.map((write) => `${write.client}:${write.table}`)).toEqual([
      "service:takeoff_item_geometries",
      "service:takeoff_items",
      "user:takeoff_items",
    ]);
    expect(harness.writes[0]).toMatchObject({ payload: { geometry: { polygon_m: NEW_OUTLINE.flat(), area_m2: 24 } } });
    const metadata = payloadOf(harness.writes[1]).metadata as Record<string, unknown>;
    expect(metadata).not.toHaveProperty("room_outline_edit_polygon_m");
    expect(metadata).toMatchObject({
      room_outline_edit_intent: OTHER_INTENT,
      room_outline_edit_base: { ...BASE_CONTENT, quantity: 24 },
      room_outline_edit_target: { ...BASE_CONTENT, designation: "Bureau 104", quantity: 24 },
    });
    expect(Object.keys(payloadOf(harness.writes[2])).sort()).toEqual(["designation", "updated_at"]);
    expect(result).toMatchObject({ replayed: false, designation: "Bureau 104", area_m2: 24, geometry: { polygon_m: NEW_OUTLINE.flat() } });
  });

  it("refuses the same intent sent with another payload", async () => {
    const harness = roomHarness({
      item: { metadata: recordedEditMetadata(updateCommand({ designation: "Bureau 104" })) },
    });
    await expect(
      runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ designation: "Bureau 105" })),
    ).rejects.toMatchObject({ status: 409 });
    expect(harness.writes).toHaveLength(0);
  });

  it.each([
    ["surface deductions in the item", { item: { metadata: { ...roomItem().metadata, surface_deductions: { geometry_id: ROOM_ITEM, revision: 1 } } } }],
    ["surface deduction zones on the geometry", { geometry: { surface_deductions: { zones: [{ id: "z1" }], revision: 1 } } }],
    ["a typed quantity", { item: { quantity: 18.5, quantity_entry_category: "measured_on_site" } }],
    ["guided reductions", { item: { quantity_reductions: [{ removed_mm: 500 }] } }],
    ["a quantity edited in the review", { item: { quantity: 22 } }],
    ["a unit edited in the review", { item: { unit: "ml" } }],
  ])("refuses an outline change on a room carrying %s, but still renames it without its quantity", async (_label, rows) => {
    const blocked = roomHarness(rows as never);
    await expect(
      runRoomOutlineCommand(blocked.context as never, JOB_ID, updateCommand({ outline: NEW_OUTLINE })),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining("ne correspond plus à la surface de son contour") });
    expect(blocked.writes).toHaveLength(0);

    const renamed = roomHarness(rows as never);
    await runRoomOutlineCommand(renamed.context as never, JOB_ID, updateCommand({ designation: "Bureau 104" }));
    expect(renamed.writes.map((write) => write.client)).toEqual(["service", "user"]);
    expect(payloadOf(renamed.writes[1])).not.toHaveProperty("quantity");
    expect(payloadOf(renamed.writes[1]).designation).toBe("Bureau 104");
  });

  it.each([
    ["off the sheet", [[40, 0], [45, 0], [45, 4], [40, 4]]],
    ["self-crossing", [[4, 0], [9, 4], [9, 0], [4, 4]]],
  ])("refuses an outline %s", async (_label, outline) => {
    const harness = roomHarness();
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline }))).rejects.toMatchObject({ status: 422 });
    expect(harness.writes).toHaveLength(0);
  });

  it("refuses a surface that was not saved as a room outline", async () => {
    const engineSurface = makeHarness({
      items: [roomItem({ metadata: { source: "vector" } })],
      geometries: [roomGeometry({ geometry: surfaceGeometry(ROOM_OUTLINE, 20, ["fill:sol"]) })],
    });
    await expect(
      runRoomOutlineCommand(engineSurface.context as never, JOB_ID, updateCommand({ designation: "Bureau 104" })),
    ).rejects.toMatchObject({ status: 409, message: "Cette surface n’a pas été enregistrée comme contour de pièce." });

    const otherGroup = roomHarness({ geometry: { geometry: surfaceGeometry(ROOM_OUTLINE, 20, ["fill:sol"]) } });
    await expect(
      runRoomOutlineCommand(otherGroup.context as never, JOB_ID, updateCommand({ designation: "Bureau 104" })),
    ).rejects.toMatchObject({ status: 409 });
    expect([...engineSurface.writes, ...otherGroup.writes]).toHaveLength(0);
  });

  it("answers 404 for an unknown item or one that is not on this sheet", async () => {
    const unknown = makeHarness();
    await expect(
      runRoomOutlineCommand(unknown.context as never, JOB_ID, updateCommand({ designation: "Bureau 104" })),
    ).rejects.toMatchObject({ status: 404 });

    const elsewhere = makeHarness({ items: [roomItem()], geometries: [] });
    await expect(
      runRoomOutlineCommand(elsewhere.context as never, JOB_ID, updateCommand({ designation: "Bureau 104" })),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("refuses to edit a room already removed", async () => {
    const harness = roomHarness({ item: { is_excluded: true, exclusion_reason: "Doublon" } });
    await expect(
      runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ designation: "Bureau 104" })),
    ).rejects.toMatchObject({ status: 409, message: "Cette pièce a déjà été retirée du relevé." });
    expect(harness.writes).toHaveLength(0);
  });
});

describe("room-outline-server remove", () => {
  it("excludes the line in one review save with the client's token and the reason, and no service-role write", async () => {
    const harness = roomHarness();
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, removeCommand({ reason: "Doublon du bureau 101" }));

    expect(harness.writes).toHaveLength(1);
    expect(harness.writes[0]).toMatchObject({ client: "user", filters: { id: ROOM_ITEM, updated_at: READ_AT } });
    expect(Object.keys(payloadOf(harness.writes[0])).sort()).toEqual(["exclusion_reason", "is_excluded", "updated_at"]);
    expect(harness.service.queries.filter((query) => query.operation !== "select")).toHaveLength(0);
    expect(harness.userClient.rpcCalls[0]).toMatchObject({
      fn: "update_takeoff_item_for_review",
      args: {
        p_tenant_id: M3_TENANT_ID,
        p_job_id: JOB_ID,
        p_item_id: ROOM_ITEM,
        p_expected_updated_at: READ_AT,
        p_fields: { is_excluded: true, exclusion_reason: "Doublon du bureau 101" },
      },
    });
    expect(harness.items[0]).toMatchObject({ is_excluded: true, metadata: roomItem().metadata });
    expect(result).toEqual({ action: "removed", item_id: ROOM_ITEM, page_id: PAGE_ID, updated_at: tokenAt(1), replayed: false });
    expect(recomputeTakeoffRulesQuietly).toHaveBeenCalledWith(expect.objectContaining({ context: "room_outline_removed" }));
  });

  it("gives a default reason", async () => {
    const harness = roomHarness();
    await runRoomOutlineCommand(harness.context as never, JOB_ID, removeCommand());
    expect(harness.userClient.rpcCalls[0]!.args).toMatchObject({ p_fields: { exclusion_reason: "Pièce retirée du relevé" } });
  });

  it("answers a room already excluded, by any gesture, as replayed without writing", async () => {
    const harness = roomHarness({
      item: { is_excluded: true, exclusion_reason: "Doublon", updated_at: "2026-12-08T09:00:07.000007+00:00" },
    });
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, removeCommand({ intent: OTHER_INTENT }));
    expect(result).toMatchObject({ action: "removed", updated_at: "2026-12-08T09:00:07.000007+00:00", replayed: true });
    expect(harness.writes).toHaveLength(0);
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
  });

  it("refuses a stale token without excluding anything", async () => {
    const harness = roomHarness({ item: { updated_at: "2026-12-08T09:00:03.000003+00:00" } });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, removeCommand())).rejects.toMatchObject({
      status: 409,
      message: "La pièce a changé depuis sa lecture. Rechargez le plan.",
    });
    expect(harness.items[0]).toMatchObject({ is_excluded: false });
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
  });

  it("reports another refusal of the review's save with its message", async () => {
    const harness = roomHarness({ reviewRefusals: [{ message: "TAKEOFF_ITEM_APPLIED_JOB_IMMUTABLE", code: "42501" }] });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, removeCommand())).rejects.toMatchObject({
      status: 409,
      message: "Impossible de mettre à jour l'item.",
    });
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
  });

  it("completes an unfinished outline before excluding the room", async () => {
    const harness = roomHarness({
      item: {
        quantity: 24,
        metadata: recordedEditMetadata(updateCommand({ outline: NEW_OUTLINE }), {
          target: { ...BASE_CONTENT, quantity: 24 },
          polygon: NEW_OUTLINE,
        }),
      },
    });
    await runRoomOutlineCommand(harness.context as never, JOB_ID, removeCommand());
    expect(harness.writes.map((write) => `${write.client}:${write.table}`)).toEqual([
      "service:takeoff_item_geometries",
      "user:takeoff_items",
    ]);
    expect(harness.writes[0]).toMatchObject({ payload: { geometry: { polygon_m: NEW_OUTLINE.flat(), area_m2: 24 } } });
    expect(harness.items[0]).toMatchObject({ is_excluded: true });
  });
});

describe("room-outline-server refusals shared by the batch and edit actions", () => {
  const commands = [
    ["propose_batch", { action: "propose_batch", page_id: PAGE_ID }],
    ["update", updateCommand({ designation: "Bureau 104" })],
    ["remove", removeCommand()],
  ] as const;

  it.each(commands)("%s: refuses a viewer", async (_action, command) => {
    const harness = roomHarness({ role: "viewer" });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({ status: 403 });
    expect(harness.writes).toHaveLength(0);
  });

  it.each(commands)("%s: refuses an unverified scale", async (_action, command) => {
    const harness = roomHarness({ scaleStatus: "unverified" });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({ status: 409 });
    expect(harness.writes).toHaveLength(0);
  });

  it.each(commands)("%s: refuses a job already sent to the quote", async (_action, command) => {
    const harness = roomHarness();
    vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValueOnce({
      id: JOB_ID, tenant_id: M3_TENANT_ID, project_id: M3_PROJECT_ID, plan_set_id: M3_PLAN_SET_ID,
      estimate_version_id: M3_VERSION_ID, status: "applied", level: "C",
    } as never);
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({ status: 409 });
    expect(harness.writes).toHaveLength(0);
  });

  it.each(commands)("%s: refuses a sheet that is not retained", async (_action, command) => {
    const harness = roomHarness({ retained: false });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command)).rejects.toMatchObject({ status: 409 });
    expect(harness.writes).toHaveLength(0);
  });

  it.each(commands)("%s: refuses a call from another project", async (_action, command) => {
    const harness = roomHarness();
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, command, OTHER_PROJECT)).rejects.toMatchObject({ status: 403 });
    expect(harness.writes).toHaveLength(0);
  });

  it("update: maps the database's refusal of the metadata write on a sent job", async () => {
    const harness = roomHarness({ itemWriteError: { message: "TAKEOFF_ITEM_APPLIED_JOB_IMMUTABLE", code: "42501" } });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ designation: "Bureau 104" }))).rejects.toMatchObject({
      status: 409,
      message: "Ce métré a déjà été envoyé au devis.",
    });
    expect(harness.userClient.rpcCalls).toHaveLength(0);
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
  });
});
