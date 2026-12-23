import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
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
import { changeSurfaceDeductions } from "@/lib/takeoff/surface-deduction-server";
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
  source_page: number | null;
  verification_justification: Record<string, unknown> | null;
  quantity_entered_at: string | null;
  quantity_entered_by: string | null;
  quantity_entry_note: string | null;
  rules_stale: boolean;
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
    source_page: 1,
    verification_justification: null,
    quantity_entered_at: null,
    quantity_entered_by: null,
    quantity_entry_note: null,
    rules_stale: false,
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
  let clock = 0;
  const nextUpdatedAt = () => `2026-12-08T09:00:${String(++clock).padStart(2, "0")}.654321+00:00`;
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
      edit_takeoff_room_outline: (args) => {
        const input = args as {
          p_item_id: string;
          p_expected_updated_at: string;
          p_geometry?: Record<string, unknown> & { area_m2: number };
          p_request: {
            action: string;
            intent: string;
            digest: string;
            reason?: string;
            changes?: { designation: string; evidence: string | null; metadata: Record<string, unknown> };
          };
        };
        rpcCalls.push({ fn: "edit_takeoff_room_outline", args: input });
        writes.push({ client: "service", table: "edit_takeoff_room_outline", payload: input, filters: {} });
        if (options?.itemWriteError) return { data: null, error: options.itemWriteError };
        const target = itemOf(input.p_item_id);
        const row = geometries.find(({ takeoff_item_id }) => takeoff_item_id === input.p_item_id);
        if (!target || !row) return { data: null, error: null };
        const { changes, action, intent, digest, reason } = input.p_request;
        const replayed = action === "remove" ? target.is_excluded : target.metadata.room_outline_edit_intent === intent;
        if (!replayed && target.updated_at !== input.p_expected_updated_at) return { data: null, error: null };
        if (changes) {
          Object.assign(target, changes, {
            updated_at: nextUpdatedAt(), rules_stale: true, is_verified: false,
            is_excluded: action === "remove", exclusion_reason: reason ?? null,
          });
          if (input.p_geometry) {
            row.geometry = input.p_geometry;
            target.quantity = input.p_geometry.area_m2;
          }
          if (action === "update") Object.assign(target.metadata, {
            room_outline_edit_intent: intent,
            room_outline_edit_command_sha256: digest,
            room_outline_edit_atomic: intent,
          });
        }
        return { data: { item: structuredClone(target), geometry: row.geometry, replayed, changed: Boolean(changes) }, error: null };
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
      takeoff_item_geometries: (q) => {
        const match = servedRows(geometries.map((row) => {
          const item = itemOf(row.takeoff_item_id);
          return {
            ...row,
            item: item ? { designation: item.designation, is_excluded: item.is_excluded } : { designation: "Bureau 101", is_excluded: false },
          };
        }), q);
        return q.cardinality === "many" ? match : { data: (match.data as unknown[])[0] ?? null, error: null };
      },
      takeoff_items: (q) => {
        if (q.operation !== "select") throw new Error("The caller's client writes items only through the review's save.");
        const match = servedRows(items, q);
        return { data: (match.data as unknown[])[0] ?? null, error: null };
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

  it("says why when the file does not hold the sheet whole, for a click as for the whole sheet", async () => {
    const message = "La page 1 ne peut pas être lue en entier : une partie du dessin est coupée ou abîmée dans le fichier.";
    // Not a conflict: the editors would take the plan for changed and close the drawing by hand.
    const refusal = { status: 422, message };
    vi.mocked(extractVectorPage).mockRejectedValue(new VectorExtractionError("incomplete", message));
    for (const command of [{ action: "propose_batch", page_id: PAGE_ID }, { action: "propose", page_id: PAGE_ID, point: [2, 2] }]) {
      await expect(runRoomOutlineCommand(roomHarness().context as never, JOB_ID, command)).rejects.toMatchObject(refusal);
    }
    vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue(roomHarness().context as never);
    await expect(changeSurfaceDeductions(JOB_ID, { action: "propose", item_id: ROOM_ITEM, page_id: PAGE_ID, point: [6, 2] })).rejects.toMatchObject(refusal);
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

describe("room-outline-server atomic edit", () => {
  it("sends the labels, name and evidence in a single RPC", async () => {
    const harness = roomHarness({ item: { is_verified: true, verification_justification: { area_printed: { note: "Fictif" } } } });
    const command = updateCommand({ designation: "Bureau 104", finish_tag: "LVT-3", note: "Plinthes à reprendre" });
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, command);
    expect(harness.writes).toHaveLength(1);
    expect(harness.rpcCalls).toEqual([{ fn: "edit_takeoff_room_outline", args: expect.objectContaining({
      p_tenant_id: M3_TENANT_ID, p_job_id: JOB_ID, p_page_id: PAGE_ID, p_item_id: ROOM_ITEM,
      p_actor_id: M3_USER_ID, p_expected_updated_at: READ_AT,
      p_request: expect.objectContaining({
        action: "update", intent: EDIT_INTENT, digest: digestOf(command), previous_polygon: ROOM_OUTLINE.flat(),
        changes: {
          designation: "Bureau 104", evidence: "Contour de pièce validé sur le plan · Repère LVT-3 · Plinthes à reprendre",
          metadata: expect.objectContaining({
            source: "room_outline_proposal", source_hash: "previous-hash", dossier_stamp: "previous-stamp",
            note: "Plinthes à reprendre", finish_tag: "LVT-3", rule_inputs: expect.objectContaining({ room: "Bureau 104" }),
          }),
        },
      }),
    }) }]);
    expect(harness.rpcCalls[0]?.args).not.toHaveProperty("p_geometry");
    expect(result).toMatchObject({
      action: "updated", designation: "Bureau 104", area_m2: 20, updated_at: tokenAt(1), replayed: false,
    });
  });

  it("returns the rule-refresh token and accepts it in the next edit, including after a replay", async () => {
    const harness = roomHarness();
    vi.mocked(recomputeTakeoffRulesQuietly).mockImplementation(async () => {
      Object.assign(harness.items[0]!, { updated_at: tokenAt(7), rules_stale: false });
      return null;
    });
    const command = updateCommand({ outline: NEW_OUTLINE });
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, command);
    expect(harness.rpcCalls[0]?.args).toMatchObject({
      p_geometry: { polygon_m: NEW_OUTLINE.flat(), area_m2: 24 },
      p_proof: { source_hash: CONTENT_HASH, dossier_stamp: "dossier-stamp-1", scale: { denominator: 100 } },
      p_request: { changes: { metadata: { rule_inputs: { model_quantity: 24 } } } },
    });
    expect(result).toMatchObject({ area_m2: 24, updated_at: tokenAt(7), replayed: false });
    expect(await runRoomOutlineCommand(harness.context as never, JOB_ID, command))
      .toMatchObject({ updated_at: tokenAt(7), replayed: true });
    const next = updateCommand({ intent: OTHER_INTENT, note: "À vérifier", expected_updated_at: tokenAt(7) });
    expect(await runRoomOutlineCommand(harness.context as never, JOB_ID, next)).toMatchObject({ note: "À vérifier", replayed: false });
  });

  it("keeps the saved token if another editor changes the line during the rule refresh", async () => {
    const harness = roomHarness();
    vi.mocked(recomputeTakeoffRulesQuietly).mockImplementationOnce(async () => {
      Object.assign(harness.items[0]!, { updated_at: tokenAt(7), designation: "Autre édition" });
      return null;
    });
    expect(await runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ designation: "Salle A" })))
      .toMatchObject({ designation: "Salle A", updated_at: tokenAt(1) });
  });

  it("restores the actual designation in rule inputs after an interrupted legacy rename", async () => {
    const legacy = updateCommand({ designation: "Légende" });
    const harness = roomHarness({ item: { metadata: {
      ...recordedEditMetadata(legacy, { target: { ...BASE_CONTENT, designation: "Légende" } }),
      rule_inputs: { source: "vector", kind: "surface", model_quantity: 20, room: "Légende" },
    } } });
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ intent: OTHER_INTENT, note: "Seuil neuf" }));
    expect(result).toMatchObject({ designation: "Bureau 102", note: "Seuil neuf", area_m2: 20 });
    expect(harness.items[0]?.metadata.rule_inputs).toMatchObject({ room: "Bureau 102", model_quantity: 20 });
  });

  it("repairs an old quantity and geometry mismatch inside the same transaction as the removal", async () => {
    const harness = roomHarness({
      item: { quantity: 24, metadata: {
        ...recordedEditMetadata(updateCommand({ outline: NEW_OUTLINE }), {
          target: { ...BASE_CONTENT, quantity: 24 }, polygon: NEW_OUTLINE,
        }),
        room_outline_edit_pending: { source_hash: CONTENT_HASH, dossier_stamp: "dossier-stamp-1" },
      } },
    });
    expect(await runRoomOutlineCommand(harness.context as never, JOB_ID, removeCommand())).toMatchObject({
      action: "removed", item_id: ROOM_ITEM, replayed: false,
    });
    expect(harness.writes).toHaveLength(1);
    expect(harness.rpcCalls[0]?.args).toMatchObject({
      p_geometry: { polygon_m: NEW_OUTLINE.flat(), area_m2: 24 },
      p_request: { repair_polygon: NEW_OUTLINE.flat(), reason: "Pièce retirée du relevé" },
    });
    expect(await runRoomOutlineCommand(harness.context as never, JOB_ID, removeCommand({ intent: OTHER_INTENT })))
      .toMatchObject({ action: "removed", replayed: true });
  });

  it("keeps quantity aligned when an interrupted edit is replaced with the still-displayed outline", async () => {
    const harness = roomHarness({
      item: { quantity: 24, evidence: "Preuve relue", metadata: {
        ...recordedEditMetadata(updateCommand({ outline: NEW_OUTLINE }), {
          target: { ...BASE_CONTENT, quantity: 24 }, polygon: NEW_OUTLINE,
        }),
        room_outline_edit_pending: { source_hash: CONTENT_HASH, dossier_stamp: "dossier-stamp-1" },
      } },
    });
    const result = await runRoomOutlineCommand(harness.context as never, JOB_ID,
      updateCommand({ intent: OTHER_INTENT, outline: ROOM_OUTLINE }));
    expect(result).toMatchObject({ area_m2: 20, geometry: { polygon_m: ROOM_OUTLINE.flat() } });
    expect(harness.items[0]).toMatchObject({ quantity: 20, evidence: "Preuve relue" });
  });

  it("rejects a stale token without recalculating the rules", async () => {
    const harness = roomHarness({ item: { updated_at: tokenAt(7) } });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ note: "Obsolète" })))
      .rejects.toMatchObject({ status: 409 });
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
  });

  it("rejects a replacement of an independently adjusted quantity but still permits a rename", async () => {
    const harness = roomHarness({ item: { quantity: 18, quantity_entry_category: "manual" } });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline: NEW_OUTLINE })))
      .rejects.toMatchObject({ status: 409 });
    expect(harness.writes).toHaveLength(0);
    expect(await runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ designation: "Bureau 103" })))
      .toMatchObject({ designation: "Bureau 103", area_m2: 20 });
    expect(harness.items[0]?.quantity).toBe(18);
  });

  it("rejects a different command using the last intent", async () => {
    const harness = roomHarness();
    await runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ designation: "Bureau 103" }));
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ designation: "Bureau 104" })))
      .rejects.toMatchObject({ status: 409 });
    expect(harness.writes).toHaveLength(1);
  });

  it("maps a segment limit refusal to a validation error", async () => {
    const harness = roomHarness({ itemWriteError: { message: "TAKEOFF_ROOM_OUTLINE_LIMIT_REACHED", code: "22023" } });
    await expect(runRoomOutlineCommand(harness.context as never, JOB_ID, updateCommand({ outline: NEW_OUTLINE })))
      .rejects.toMatchObject({ status: 422 });
    expect(recomputeTakeoffRulesQuietly).not.toHaveBeenCalled();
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

});
