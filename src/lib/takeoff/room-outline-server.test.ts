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
import { readRoomOutlineSheetForContext, runRoomOutlineCommand } from "@/lib/takeoff/room-outline-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { checkAttestedTakeoffPlan, readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({
  getAuthenticatedTakeoffContext: vi.fn(),
  getTakeoffJobDetailByIdOrThrow: vi.fn(),
}));
vi.mock("@/lib/takeoff/rules/plan-revisions-server", () => ({ readPlanRevisionSelection: vi.fn() }));
vi.mock("@/lib/takeoff/rules/recompute-server", () => ({ recomputeTakeoffRulesQuietly: vi.fn() }));
vi.mock("@/lib/takeoff/vectors/read-server", () => ({
  checkAttestedTakeoffPlan: vi.fn(),
  readAttestedTakeoffPlan: vi.fn(),
}));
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

function makeHarness(options?: { role?: "admin" | "engineer" | "viewer"; scaleStatus?: "verified" | "unverified" }) {
  const scaleStatus = options?.scaleStatus ?? "verified";
  const reading = {
    schema_version: 1,
    reading_version: 20,
    mode: "layers",
    size_pt: [1190, 842],
    rotate: 0,
    location: { zone: "Z1", level: "RDC", source: "page_triage" },
    scale: {
      status: scaleStatus,
      reason: null,
      denominator: 100,
      cartouche: null,
      format: { cartouche: "A3", page_mm: [420, 297], matches: true },
      cotes: [],
      calibration: null,
    },
    legend: [],
    detection: 1,
    groups: [],
    groups_total: 0,
    labels: null,
    surfaces: [],
  };
  const existingGeometry = {
    schema_version: 1,
    kind: "surface",
    network: null,
    material: null,
    dn: null,
    zone: "Z1",
    level: "RDC",
    groups: ["fill:mur"],
    segments_m: [],
    polygon_m: [0, 0, 4, 0, 4, 3, 0, 3],
    length_m: null,
    area_m2: 12,
    transform: null,
  };
  const single = (row: Record<string, unknown>, query: FakeQuery) => {
    const match = servedRows([row], query);
    return { data: (match.data as unknown[])[0] ?? null, error: null };
  };
  const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const service = createSupabaseFake({
    rpc: {
      read_takeoff_surface_dossier_stamp: () => ({ data: "dossier-stamp-1", error: null }),
      write_takeoff_room_outline: (args) => {
        rpcCalls.push({ fn: "write_takeoff_room_outline", args: args as Record<string, unknown> });
        return { data: { item_id: CREATED_ITEM, replayed: false }, error: null };
      },
    },
  });
  vi.mocked(createServiceRoleClient).mockReturnValue(service.client as never);
  const userClient = createSupabaseFake({
    tables: {
      estimate_projects: (q) => single({ id: M3_PROJECT_ID, tenant_id: M3_TENANT_ID, user_id: M3_USER_ID, is_archived: false }, q),
      takeoff_jobs: (q) => single({ id: JOB_ID, tenant_id: M3_TENANT_ID, preparation_snapshot: sealedSnapshot() }, q),
      takeoff_vector_pages: (q) => single({
        id: PAGE_ID, tenant_id: M3_TENANT_ID, job_id: JOB_ID, plan_file_id: FILE_ID,
        source_file_name: "A9.1-sols-fictif.pdf", source_page: 1, reading,
      }, q),
      takeoff_item_geometries: (q) => servedRows([
        {
          tenant_id: M3_TENANT_ID,
          job_id: JOB_ID,
          vector_page_id: PAGE_ID,
          takeoff_item_id: EXISTING_ITEM,
          geometry: existingGeometry,
          surface_deductions: null,
          item: { designation: "Bureau 101", is_excluded: false },
        },
      ], q),
    },
  });
  const context = {
    supabase: userClient.client,
    tenantId: M3_TENANT_ID,
    userId: M3_USER_ID,
    tenantRole: options?.role ?? "engineer",
  };
  return { context, rpcCalls };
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
