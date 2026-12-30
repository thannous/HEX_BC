import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import {
  createSupabaseFake, servedRows, type FakeQuery, M3_ITEM_ID, M3_PLAN_SET_ID,
  M3_PROJECT_ID, M3_TENANT_ID, M3_USER_ID, M3_VERSION_ID,
} from "@/lib/takeoff/metre-m3.test-utils";
import { buildPlanFileStoragePath } from "@/lib/takeoff/plan-file-display-name";
import { PLAN_FILE_MAX_SIZE_BYTES } from "@/lib/takeoff/plans";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { createEmptyTakeoffPreparation, createTakeoffPreparationSnapshot, takeoffPreparationSourceSchema } from "@/lib/takeoff/preparation";
import { getTakeoffVectorReading, readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";

vi.mock("@/lib/supabase/service-role", () => ({ createServiceRoleClient: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(), getTakeoffJobDetailByIdOrThrow: vi.fn() }));

// The plan route serves the very bytes an analysis attested. Its reader checks the stored size before it reads the
// object: a plan replaced by an oversized object is refused without being downloaded into memory.
const JOB_ID = "aaaaaaaa-1111-4aaa-8aaa-aaaaaaaaaaaa";
const FILE_ID = "bbbbbbbb-2222-4bbb-8bbb-bbbbbbbbbbbb";
const BYTES = new TextEncoder().encode("%PDF-1.4 plan fictif");
const FILE_PATH = buildPlanFileStoragePath({ tenantId: M3_TENANT_ID, setId: M3_PLAN_SET_ID, fileId: FILE_ID, fileName: "plan-fictif.pdf" });

function snapshot() {
  const preparation = createEmptyTakeoffPreparation();
  preparation.objective = "extract_quantities";
  preparation.objective_confirmed = true;
  preparation.scope.inclusions = ["Plan fictif"];
  preparation.scope.confirmed = true;
  preparation.conventions.unit = "u";
  preparation.conventions.confirmed = true;
  preparation.destination.confirmed = true;
  preparation.sources = [takeoffPreparationSourceSchema.parse({
    document_id: FILE_ID, document_name: "plan-fictif.pdf", kind: "plan", revision: "A", source_version: "fixture",
    pages: [], active: true, confirmed: true, plan_set_id: M3_PLAN_SET_ID, file_path: FILE_PATH,
    content_hash: createHash("sha256").update(BYTES).digest("hex"),
  })];
  return createTakeoffPreparationSnapshot({ preparation, confirmedBy: "11111111-1111-4111-8111-111111111111",
    confirmedAt: "2026-11-21T00:00:00.000Z", revision: 1 });
}

function storage(stored: { size: number } | null, served: Uint8Array) {
  const fake = createSupabaseFake({ storage: {
    [PLAN_FILES_BUCKET]: (call) => call.method === "info"
      ? { data: stored, error: stored ? null : { message: "missing" } }
      : { data: new Blob([served as BlobPart]), error: null },
  } });
  vi.mocked(createServiceRoleClient).mockReturnValue(fake.client as never);
  return fake;
}

beforeEach(() => {
  vi.clearAllMocks();
  const session = createSupabaseFake({ tables: {
    takeoff_jobs: () => ({ data: { plan_set_id: M3_PLAN_SET_ID, preparation_snapshot: snapshot(), estimate_version_id: null }, error: null }),
    plan_files: () => ({ data: { file_path: FILE_PATH, file_name: "plan-fictif.pdf" }, error: null }),
  } });
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ supabase: session.client, tenantId: M3_TENANT_ID } as never);
});

describe("readAttestedTakeoffPlan", () => {
  it("serves the attested bytes after checking their stored size", async () => {
    const fake = storage({ size: BYTES.byteLength }, BYTES);
    expect(new Uint8Array(await readAttestedTakeoffPlan(JOB_ID, FILE_ID))).toEqual(BYTES);
    expect(fake.storageCalls.map((call) => call.method)).toEqual(["info", "download"]);
  });

  it("never downloads an object larger than a plan may be", async () => {
    const fake = storage({ size: PLAN_FILE_MAX_SIZE_BYTES + 1 }, BYTES);
    await expect(readAttestedTakeoffPlan(JOB_ID, FILE_ID)).rejects.toMatchObject({ status: 404 });
    expect(fake.storageCalls.map((call) => call.method)).toEqual(["info"]);
  });

  it("refuses an object whose size changed between the check and the read", async () => {
    storage({ size: BYTES.byteLength }, new TextEncoder().encode("%PDF-1.4 plan fictif remplacé"));
    await expect(readAttestedTakeoffPlan(JOB_ID, FILE_ID)).rejects.toMatchObject({ status: 404 });
  });

  it("refuses an object of the attested size whose content is another", async () => {
    const fake = storage({ size: BYTES.byteLength }, BYTES.map((byte, index) => index === 9 ? byte ^ 1 : byte));
    await expect(readAttestedTakeoffPlan(JOB_ID, FILE_ID)).rejects.toMatchObject({ status: 404 });
    expect(fake.storageCalls.map((call) => call.method)).toEqual(["info", "download"]);
  });

  it("refuses an object the storage cannot describe", async () => {
    const fake = storage(null, BYTES);
    await expect(readAttestedTakeoffPlan(JOB_ID, FILE_ID)).rejects.toMatchObject({ status: 404 });
    expect(fake.storageCalls.map((call) => call.method)).toEqual(["info"]);
  });
});

describe("vector reader permissions on a version-linked project", () => {
  const otherOwner = "dddddddd-4444-4444-8444-dddddddddddd";
  const surfaceItem = "eeeeeeee-5555-4555-8555-eeeeeeeeeeee";
  it.each([
    { role: "engineer", owner: otherOwner, canValidate: false },
    { role: "engineer", owner: M3_USER_ID, canValidate: true },
    { role: "admin", owner: otherOwner, canValidate: true },
  ])("returns can_validate=$canValidate on a retained sheet for $role with owner $owner", async ({ role, owner, canValidate }) => {
    const sealed = snapshot();
    const pageId = "cccccccc-3333-4333-8333-cccccccccccc";
    const jobScope = { tenant_id: M3_TENANT_ID, job_id: JOB_ID };
    const projectScope = { tenant_id: M3_TENANT_ID, project_id: M3_PROJECT_ID };
    const job = { id: JOB_ID, ...projectScope, plan_set_id: M3_PLAN_SET_ID,
      estimate_version_id: M3_VERSION_ID, status: "completed", level: "C" };
    const reading = {
      schema_version: 1, reading_version: 19, mode: "layers", size_pt: [1190, 842], rotate: 0,
      location: { zone: null, level: null, source: null },
      scale: { status: "verified", reason: null, denominator: 50, cartouche: null, format: { cartouche: "Format A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null },
      legend: [], detection: 1, groups: [], groups_total: 0, labels: null, surfaces: [],
    };
    const geometry = { schema_version: 1, kind: "network", network: "EF", material: "per", dn: 16,
      zone: null, level: null, groups: [], segments_m: [[0, 0, 5, 0]], polygon_m: null, length_m: 5, area_m2: null, transform: null };
    const single = (row: Record<string, unknown>, query: FakeQuery) => {
      const match = servedRows([row], query);
      return { data: (match.data as unknown[])[0] ?? null, error: null };
    };
    const session = createSupabaseFake({
      tables: {
        takeoff_vector_pages: q => servedRows([{ ...jobScope, id: pageId, plan_file_id: FILE_ID, source_page: 1,
          source_file_name: "plan-fictif.pdf", reading }], q),
        takeoff_item_geometries: q => servedRows([{ ...jobScope, vector_page_id: pageId, takeoff_item_id: M3_ITEM_ID, geometry },
          { ...jobScope, vector_page_id: pageId, takeoff_item_id: surfaceItem,
            geometry: { ...geometry, kind: "surface", network: null, material: null, dn: null, segments_m: [],
              polygon_m: [0, 0, 5, 0, 5, 4, 0, 4], length_m: null, area_m2: 20 } }], q),
        takeoff_jobs: q => single({ ...job, preparation_snapshot: sealed }, q),
        takeoff_preparations: q => single({ ...projectScope, draft: sealed.preparation }, q),
        plan_sets: q => servedRows([{ ...projectScope, id: M3_PLAN_SET_ID }], q),
        plan_files: q => servedRows([{ id: FILE_ID, tenant_id: M3_TENANT_ID, plan_set_id: M3_PLAN_SET_ID,
          file_name: "plan-fictif.pdf", file_path: FILE_PATH, file_hash: sealed.preparation.sources[0].content_hash,
          file_size_bytes: BYTES.byteLength, page_count: 1, updated_at: null, metadata: {} }], q),
        estimate_projects: q => {
          expect(q.filters).toEqual(expect.arrayContaining([
            { kind: "eq", column: "tenant_id", value: M3_TENANT_ID },
            { kind: "eq", column: "id", value: M3_PROJECT_ID },
            { kind: "eq", column: "is_archived", value: false },
          ]));
          return single({ id: M3_PROJECT_ID, tenant_id: M3_TENANT_ID, user_id: owner, is_archived: false }, q);
        },
      },
      rpc: { has_takeoff_send_attestation: args => {
        expect(args).toEqual({ p_tenant_id: M3_TENANT_ID, p_job_id: JOB_ID });
        return { data: true, error: null };
      } },
    });
    vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({
      supabase: session.client, tenantId: M3_TENANT_ID, userId: M3_USER_ID, tenantRole: role,
    } as never);
    vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValue(job as never);
    const { pages } = await getTakeoffVectorReading(JOB_ID);
    expect(pages[0].pipe_trace_sheet).toMatchObject({ retained: true, scale_usable: true, can_validate: canValidate });
    expect(pages[0].surface_sheet).toMatchObject({ can_edit: true });
  });
});

it.each([undefined, "local_quota", "local_access", "local_model_unavailable"] as const)(
  "returns stored classes and geometry in the review with stop %s",
  async (reason) => {
    const pageId = "cccccccc-3333-4333-8333-cccccccccccc";
    const scope = { tenant_id: M3_TENANT_ID, job_id: JOB_ID };
    const group = { id: "fixture-ef", colors: ["#0000ff"], candidates: [], near_white: false,
      length_pt: 200, class: "EF", source: "keyword", confidence: null };
    const stop = reason ? { reason, message: "Arrêt fictif", from_earlier_page: false } : undefined;
    const reading = {
      schema_version: 1, reading_version: 19, mode: "layers", size_pt: [1190, 842], rotate: 0,
      location: { zone: null, level: null, source: null },
      scale: { status: "format", reason: null, denominator: 50, cartouche: null, format: { cartouche: "Format A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null },
      legend: [], detection: 1, groups: [group], groups_total: 1, labels: null, surfaces: [],
      ...(stop && { decisions: {
        prompt_version: "takeoff-vector-groups-v2-local", candidates: 1, eligible: 1, left_out: 0, dedicated_left_out: 0,
        calls: { batch: 1, dedicated: 0, failed: 1 }, answered: 0, total_tokens: 0, latency_ms: 10, stop,
      } }),
    };
    const geometry = { schema_version: 1, kind: "network", network: "EF", material: "per", dn: 16,
      zone: null, level: null, groups: [group.id], segments_m: [[0, 0, 5, 0]], polygon_m: null, length_m: 5, area_m2: null, transform: null };
    const session = createSupabaseFake({ tables: {
      takeoff_vector_pages: query => servedRows([{ ...scope, id: pageId, plan_file_id: null, source_page: 1,
        source_file_name: "plan-fictif.pdf", reading }], query),
      takeoff_item_geometries: query => servedRows([{ ...scope, vector_page_id: pageId, takeoff_item_id: M3_ITEM_ID, geometry }], query),
    } });
    vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ supabase: session.client, tenantId: M3_TENANT_ID } as never);
    vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValue({ id: JOB_ID, plan_set_id: null, estimate_version_id: null } as never);
    const { pages } = await getTakeoffVectorReading(JOB_ID);
    expect(pages[0].reading.groups).toEqual([group]);
    expect(pages[0].reading.decisions?.stop).toEqual(stop);
    expect(pages[0].items).toEqual([{ takeoff_item_id: M3_ITEM_ID, geometry }]);
  },
);

it("exposes trimmed finish_tag from item metadata only for included room outline items", async () => {
  const pageId = "cccccccc-3333-4333-8333-cccccccccccc";
  const excludedItem = "ffffffff-6666-4666-8666-ffffffffffff";
  const scope = { tenant_id: M3_TENANT_ID, job_id: JOB_ID };
  const reading = {
    schema_version: 1, reading_version: 19, mode: "layers", size_pt: [1190, 842], rotate: 0,
    location: { zone: null, level: null, source: null },
    scale: { status: "format", reason: null, denominator: 50, cartouche: null, format: { cartouche: "Format A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null },
    legend: [], detection: 1, groups: [], groups_total: 0, labels: null, surfaces: [],
  };
  const surfaceGeometry = {
    schema_version: 1, kind: "surface", network: null, material: null, dn: null,
    zone: null, level: null, groups: ["proposal:piece"], segments_m: [],
    polygon_m: [0, 0, 4, 0, 4, 3, 0, 3], length_m: null, area_m2: 12, transform: null,
  };
  const session = createSupabaseFake({
    tables: {
      takeoff_vector_pages: query => servedRows([{ ...scope, id: pageId, plan_file_id: null, source_page: 1,
        source_file_name: "plan-sols.pdf", reading }], query),
      takeoff_item_geometries: query => servedRows([
        {
          ...scope,
          vector_page_id: pageId,
          takeoff_item_id: M3_ITEM_ID,
          geometry: surfaceGeometry,
          item: { designation: "Bureau 101", exclusion_reason: null, is_excluded: false, metadata: { finish_tag: " LVT-1 " } },
        },
        {
          ...scope,
          vector_page_id: pageId,
          takeoff_item_id: excludedItem,
          geometry: surfaceGeometry,
          item: { designation: "Doublon", exclusion_reason: "Doublon", is_excluded: true, metadata: { finish_tag: "LVT-1" } },
        },
      ], query),
    },
  });
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ supabase: session.client, tenantId: M3_TENANT_ID } as never);
  vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValue({ id: JOB_ID, plan_set_id: null, estimate_version_id: null } as never);

  const { pages } = await getTakeoffVectorReading(JOB_ID);
  expect(pages[0].items).toEqual([
    { takeoff_item_id: M3_ITEM_ID, geometry: surfaceGeometry, dxf_label: "Bureau 101", is_excluded: false, finish_tag: "LVT-1" },
    { takeoff_item_id: excludedItem, geometry: surfaceGeometry, is_excluded: true },
  ]);
});

it("says of a network line whether it is excluded, its quantity as reviewed and its doubts, for the included one only", async () => {
  const pageId = "cccccccc-3333-4333-8333-cccccccccccc";
  const excludedItem = "ffffffff-6666-4666-8666-ffffffffffff";
  const olderItem = "eeeeeeee-5555-4555-8555-eeeeeeeeeeee";
  const [waitingItem, keptItem] = ["aaaaaaaa-7777-4777-8777-aaaaaaaaaaaa", "bbbbbbbb-8888-4888-8888-bbbbbbbbbbbb"];
  const scope = { tenant_id: M3_TENANT_ID, job_id: JOB_ID };
  const reading = {
    schema_version: 1, reading_version: 19, mode: "layers", size_pt: [1190, 842], rotate: 0,
    location: { zone: null, level: null, source: null },
    scale: { status: "format", reason: null, denominator: 50, cartouche: null, format: { cartouche: "Format A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null },
    legend: [], detection: 1, groups: [], groups_total: 0, labels: null, surfaces: [],
  };
  const geometry = { schema_version: 1, kind: "network", network: "EF", sub_network: "EF-Nord", material: "cuivre", dn: 22,
    zone: null, level: null, groups: [], segments_m: [[0, 0, 5, 0]], polygon_m: null, length_m: 5, area_m2: null, transform: null };
  const row = (takeoff_item_id: string, item: Record<string, unknown>) => ({ ...scope, vector_page_id: pageId, takeoff_item_id, geometry,
    item: { designation: "EF · EF-Nord cuivre DN 22", exclusion_reason: null, is_excluded: false, ...item } });
  const session = createSupabaseFake({ tables: {
    takeoff_vector_pages: query => servedRows([{ ...scope, id: pageId, plan_file_id: null, source_page: 1, source_file_name: "plan-fictif.pdf",
      reading }], query),
    takeoff_item_geometries: query => servedRows([
      row(M3_ITEM_ID, { quantity: 4.8, unit: "ml", metadata: { confidence: { rule_version: 3, doubts: ["SCALE_NOT_CHECKED"] } } }),
      row(excludedItem, { is_excluded: true, exclusion_reason: "Doublon", quantity: 5, unit: "ml", metadata: {} }),
      row(olderItem, { quantity: "5", unit: "ml", metadata: { vector: { kind: "network" } } }),
      ...[waitingItem, keptItem].map((id) => ({ ...row(id, { designation: "EF cuivre Ø 22 · Proposé par l’IA, à vérifier", is_excluded: id === waitingItem, quantity: 5, unit: "ml", metadata: {} }), geometry: { ...geometry, proposed: true } })),
    ], query),
  } });
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ supabase: session.client, tenantId: M3_TENANT_ID } as never);
  vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValue({ id: JOB_ID, plan_set_id: null, estimate_version_id: null } as never);

  const { pages } = await getTakeoffVectorReading(JOB_ID);
  const byId = new Map(pages[0].items.map((item) => [item.takeoff_item_id, item]));
  expect(byId.get(M3_ITEM_ID)).toMatchObject({ is_excluded: false, current_quantity: { quantity: 4.8, unit: "ml" },
    confidence_doubts: ["SCALE_NOT_CHECKED"] });
  expect(byId.get(excludedItem)).toEqual({ takeoff_item_id: excludedItem, geometry, is_excluded: true });
  // A line read before the confidence rule says so.
  expect(byId.get(olderItem)).toMatchObject({ current_quantity: { quantity: 5, unit: "ml" }, confidence_doubts: ["RULE_NOT_APPLIED"] });
  // What a card proposes is traced and exported once a person includes it.
  expect([waitingItem, keptItem].map((id) => byId.get(id)?.pipe_trace_excluded)).toEqual([true, undefined]);
});

it("exposes room_outline updated_at and note only for included room_outline_proposal surfaces", async () => {
  const pageId = "cccccccc-3333-4333-8333-cccccccccccc";
  const detectedSurface = "eeeeeeee-5555-4555-8555-eeeeeeeeeeee";
  const excludedRoom = "ffffffff-6666-4666-8666-ffffffffffff";
  const scope = { tenant_id: M3_TENANT_ID, job_id: JOB_ID };
  const reading = {
    schema_version: 1, reading_version: 19, mode: "layers", size_pt: [1190, 842], rotate: 0,
    location: { zone: null, level: null, source: null },
    scale: { status: "verified", reason: null, denominator: 50, cartouche: null, format: { cartouche: "Format A3", page_mm: [420, 297], matches: true }, cotes: [], calibration: null },
    legend: [], detection: 1, groups: [], groups_total: 0, labels: null, surfaces: [],
  };
  const roomGeometry = {
    schema_version: 1, kind: "surface", network: null, material: null, dn: null,
    zone: null, level: null, groups: ["proposal:piece"], segments_m: [],
    polygon_m: [0, 0, 4, 0, 4, 3, 0, 3], length_m: null, area_m2: 12, transform: null,
  };
  const plainGeometry = { ...roomGeometry, groups: ["fill:mur"] };
  const updatedAt = "2026-12-08T10:00:00.123456+00:00";
  const session = createSupabaseFake({
    tables: {
      takeoff_vector_pages: query => servedRows([{ ...scope, id: pageId, plan_file_id: null, source_page: 1,
        source_file_name: "plan-sols.pdf", reading }], query),
      takeoff_item_geometries: query => servedRows([
        {
          ...scope,
          vector_page_id: pageId,
          takeoff_item_id: M3_ITEM_ID,
          geometry: roomGeometry,
          item: {
            designation: "Bureau 101",
            exclusion_reason: null,
            is_excluded: false,
            updated_at: updatedAt,
            metadata: { source: "room_outline_proposal", finish_tag: "LVT-1", note: " Seuil alu " },
          },
        },
        {
          ...scope,
          vector_page_id: pageId,
          takeoff_item_id: detectedSurface,
          geometry: plainGeometry,
          item: {
            designation: "Local technique",
            exclusion_reason: null,
            is_excluded: false,
            updated_at: updatedAt,
            metadata: { source: "vector_room" },
          },
        },
        {
          ...scope,
          vector_page_id: pageId,
          takeoff_item_id: excludedRoom,
          geometry: roomGeometry,
          item: {
            designation: "Pièce retirée",
            exclusion_reason: "Doublon",
            is_excluded: true,
            updated_at: updatedAt,
            metadata: { source: "room_outline_proposal", note: "Ignorer" },
          },
        },
      ], query),
    },
  });
  vi.mocked(getAuthenticatedTakeoffContext).mockResolvedValue({ supabase: session.client, tenantId: M3_TENANT_ID } as never);
  vi.mocked(getTakeoffJobDetailByIdOrThrow).mockResolvedValue({ id: JOB_ID, plan_set_id: null, estimate_version_id: null } as never);

  const { pages } = await getTakeoffVectorReading(JOB_ID);
  expect(pages[0].items).toEqual([
    {
      takeoff_item_id: M3_ITEM_ID,
      geometry: roomGeometry,
      dxf_label: "Bureau 101",
      is_excluded: false,
      finish_tag: "LVT-1",
      room_outline: { updated_at: updatedAt, note: "Seuil alu" },
    },
    { takeoff_item_id: detectedSurface, geometry: plainGeometry, dxf_label: "Local technique", is_excluded: false },
    { takeoff_item_id: excludedRoom, geometry: roomGeometry, is_excluded: true },
  ]);
});
