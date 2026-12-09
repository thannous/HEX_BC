import { beforeEach, describe, expect, it, vi } from "vitest";

import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { ROOM_OUTLINE_GROUP_ID } from "@/lib/takeoff/vectors/room-outlines";

import { PLAN_LAYERS_LIMITS } from "./contracts";

const mockGetAuth = vi.fn();
const mockRequireAffaireAccess = vi.fn();
const mockReadPlanTraces = vi.fn();
const mockReadAllRows = vi.fn();
const mockReadAllRowsInChunks = vi.fn();

vi.mock("@/lib/takeoff/job-read-server", () => ({
  getAuthenticatedTakeoffContext: () => mockGetAuth(),
}));

vi.mock("@/lib/affaires/access-server", () => ({
  requireAffaireAccess: (...args: unknown[]) => mockRequireAffaireAccess(...args),
}));

vi.mock("@/lib/takeoff/plan-traces/server", () => ({
  readPlanTraces: (...args: unknown[]) => mockReadPlanTraces(...args),
}));

vi.mock("@/lib/supabase/read-all", () => ({
  readAllRows: (factory: () => unknown, options?: unknown) => mockReadAllRows(factory, options),
  readAllRowsInChunks: (ids: readonly unknown[], factory: (chunk: readonly unknown[]) => unknown, options?: unknown) =>
    mockReadAllRowsInChunks(ids, factory, options),
}));

import { readPlanLayers } from "./server";

const TENANT_ID = "10000000-0000-4000-8000-000000000001";
const PROJECT_ID = "20000000-0000-4000-8000-000000000002";
const PLAN_ID = "30000000-0000-4000-8000-000000000003";
const PLAN_FILE_ID = "40000000-0000-4000-8000-000000000004";
const PLAN_SET_ID = "50000000-0000-4000-8000-000000000005";
const JOB_ID = "60000000-0000-4000-8000-000000000006";
const VP_ID = "70000000-0000-4000-8000-000000000007";
const COUNT_PAGE_ID = "80000000-0000-4000-8000-000000000008";
const ITEM_A = "a0000000-0000-4000-8000-000000000001";
const ITEM_B = "b0000000-0000-4000-8000-000000000002";
const ITEM_C = "b0000000-0000-4000-8000-000000000003";
const TRACE_1 = "c0000000-0000-4000-8000-000000000001";
const TRACE_2 = "c0000000-0000-4000-8000-000000000002";
const TRACE_3 = "c0000000-0000-4000-8000-000000000003";
const ANSWER_B_OLD = "d0000000-0000-4000-8000-000000000001";
const ANSWER_B_CUR = "d0000000-0000-4000-8000-000000000002";
const MARK_1 = "e0000000-0000-4000-8000-000000000001";
const ROOM_ITEM_1 = "f0000000-0000-4000-8000-000000000001";
const ROOM_ITEM_EXCLUDED = "f0000000-0000-4000-8000-000000000002";
const NETWORK_ITEM = "f0000000-0000-4000-8000-000000000003";
const REV_1 = "90000000-0000-4000-8000-000000000001";
const REV_2 = "90000000-0000-4000-8000-000000000002";
const SHA = "b".repeat(64);

const USABLE_SCALE = {
  source: "vector" as const,
  denominator: 100,
  label: "1/100",
};

type MockQueryState = {
  table: string;
  columns?: string;
  eqs: Record<string, unknown>;
  ins: Record<string, readonly unknown[]>;
  orders: Array<{ column: string; ascending?: boolean }>;
  range?: [number, number];
};

function createMockSupabase(handlers: {
  countPage?: unknown;
  attributions?: unknown[];
  tableRows?: Record<string, (state: MockQueryState) => unknown[]>;
}) {
  const readAllCalls: Array<{ table: string; options: unknown }> = [];
  const chunkReads: MockQueryState[] = [];
  const rangeCalls: Array<[number, number]> = [];

  const from = (table: string) => {
    const state: MockQueryState = { table, eqs: {}, ins: {}, orders: [] };
    const builder = {
      select: (columns?: string) => {
        state.columns = columns;
        return builder;
      },
      eq: (column: string, value: unknown) => {
        state.eqs[column] = value;
        return builder;
      },
      in: (column: string, values: readonly unknown[]) => {
        state.ins[column] = values;
        return builder;
      },
      order: (column: string, options?: { ascending?: boolean }) => {
        state.orders.push({ column, ascending: options?.ascending });
        return builder;
      },
      range: (fromIndex: number, toIndex: number) => {
        state.range = [fromIndex, toIndex];
        rangeCalls.push([fromIndex, toIndex]);
        if (table === "takeoff_count_mark_attributions") {
          const rows = handlers.attributions ?? [];
          return Promise.resolve({ data: rows.slice(fromIndex, toIndex + 1), error: null });
        }
        return Promise.resolve({ data: [], error: null });
      },
      limit: (count: number) => {
        if (table === "takeoff_count_mark_attributions") {
          const rows = handlers.attributions ?? [];
          return Promise.resolve({ data: rows.slice(0, count), error: null });
        }
        return Promise.resolve({ data: [], error: null });
      },
      maybeSingle: () => {
        if (table === "takeoff_count_pages") {
          return Promise.resolve({ data: handlers.countPage ?? null, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      },
      __state: state,
    };
    return builder;
  };

  mockReadAllRows.mockImplementation((factory: () => { __state: MockQueryState }, options?: unknown) => {
    const built = factory();
    readAllCalls.push({ table: built.__state.table, options });
    const fn = handlers.tableRows?.[built.__state.table];
    return Promise.resolve({ data: fn ? fn(built.__state) : [], error: null });
  });

  mockReadAllRowsInChunks.mockImplementation(
    (ids: readonly unknown[], factory: (chunk: readonly unknown[]) => { __state: MockQueryState }) => {
      const built = factory(ids);
      chunkReads.push(built.__state);
      const fn = handlers.tableRows?.[built.__state.table];
      return Promise.resolve({ data: fn ? fn(built.__state) : [], error: null });
    },
  );

  return { supabase: { from }, readAllCalls, rangeCalls, chunkReads };
}

/** The three fields of a page's reading the server reads for the rooms (its JSON paths), from a whole reading. */
function roomGeometry(reading: VectorPageRecord) {
  return { size_pt: reading.size_pt, rotate: reading.rotate, scale: reading.scale };
}

function validVectorReading(overrides: Partial<VectorPageRecord> = {}): VectorPageRecord {
  return {
    schema_version: 1,
    reading_version: 1,
    mode: "colours",
    size_pt: [1000, 800],
    rotate: 0,
    location: { zone: null, level: null, source: null },
    scale: {
      status: "verified",
      denominator: 100,
      reason: null,
      cartouche: null,
      format: { cartouche: null, page_mm: [352.78, 282.22], matches: true },
      cotes: [],
      calibration: null,
    },
    legend: [],
    detection: null,
    groups: [],
    groups_total: 0,
    labels: null,
    surfaces: [],
    ...overrides,
  };
}

describe("readPlanLayers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetAuth.mockResolvedValue({ tenantId: TENANT_ID });
  });

  it("aggregates sibling traces (including refused values), latest-revision count marks, item labels, and saved room outlines", async () => {
    const widthM = pointsToMetres(1000, 100);
    const heightM = pointsToMetres(800, 100);

    const { supabase, readAllCalls, chunkReads } = createMockSupabase({
      countPage: { id: COUNT_PAGE_ID, plan_file_id: PLAN_FILE_ID, width: 1000, height: 800, rotation: 0 },
      attributions: [
        {
          mark_id: MARK_1,
          answer_id: ANSWER_B_CUR,
          state: "retained",
          mark: { id: MARK_1, x: 0.4, y: 0.5, origin: "manual" },
        },
      ],
      tableRows: {
        takeoff_item_answers: () => [
          {
            id: ANSWER_B_OLD,
            item_id: ITEM_B,
            plan_file_id: PLAN_FILE_ID,
            plan_content_sha256: SHA,
            reading_revision: 1,
          },
          {
            id: ANSWER_B_CUR,
            item_id: ITEM_B,
            plan_file_id: PLAN_FILE_ID,
            plan_content_sha256: SHA,
            reading_revision: 2,
          },
        ],
        takeoff_list_revisions: () => [
          { id: REV_1, revision: 1 },
          { id: REV_2, revision: 2 },
        ],
        takeoff_list_revision_entries: (state) => {
          if (state.eqs.revision_id === REV_2) {
            return [
              { item_id: ITEM_A, label: "Cloisons BA13", expected_unit: "ml" },
              { item_id: ITEM_C, label: "Gaine technique", expected_unit: "ml" },
            ];
          }
          return [{ item_id: ITEM_B, label: "Prises 16A", expected_unit: "u" }];
        },
        takeoff_vector_pages: () => [
          {
            id: VP_ID,
            job_id: JOB_ID,
            plan_file_id: PLAN_FILE_ID,
            source_page: 1,
            ...roomGeometry(validVectorReading()),
          },
        ],
        takeoff_jobs: () => [
          {
            id: JOB_ID,
            plan_set_id: PLAN_SET_ID,
            status: "completed",
            created_at: "2026-12-08T08:00:00Z",
            sources: [
              {
                document_id: PLAN_FILE_ID,
                kind: "plan",
                active: true,
                confirmed: true,
                plan_set_id: PLAN_SET_ID,
                content_hash: SHA,
              },
            ],
          },
        ],
        takeoff_item_geometries: () => [
          {
            takeoff_item_id: ROOM_ITEM_1,
            geometry: {
              kind: "surface",
              groups: [ROOM_OUTLINE_GROUP_ID],
              polygon_m: [0, 0, widthM * 0.5, 0, widthM * 0.5, heightM * 0.25, 0, heightM * 0.25],
              holes_m: [],
              area_m2: 24.5,
            },
            item: {
              id: ROOM_ITEM_1,
              designation: "Séjour",
              quantity: 24.5,
              is_excluded: false,
              metadata: { source: "room_outline_proposal", finish_tag: "Parquet" },
            },
          },
          {
            takeoff_item_id: ROOM_ITEM_EXCLUDED,
            geometry: {
              kind: "surface",
              groups: [ROOM_OUTLINE_GROUP_ID],
              polygon_m: [0, 0, 1, 0, 1, 1],
              area_m2: 1,
            },
            item: {
              id: ROOM_ITEM_EXCLUDED,
              designation: "Retirée",
              quantity: 1,
              is_excluded: true,
              metadata: { source: "room_outline_proposal" },
            },
          },
          {
            takeoff_item_id: NETWORK_ITEM,
            geometry: {
              kind: "network",
              groups: [],
              segments_m: [[0, 0, 2, 0]],
            },
            item: {
              id: NETWORK_ITEM,
              designation: "Canalisation",
              quantity: 2,
              is_excluded: false,
              metadata: {},
            },
          },
        ],
      },
    });

    mockRequireAffaireAccess.mockResolvedValue({
      context: { supabase, tenantId: TENANT_ID },
      project: { id: PROJECT_ID },
    });

    mockReadPlanTraces.mockResolvedValue({
      pages: [
        {
          page: 1,
          geometry: { width: 1000, height: 800, rotation: 0 },
          traces: [
            {
              id: TRACE_1,
              itemId: ITEM_A,
              kind: "length",
              origin: "hand",
              points: [
                { x: 0.1, y: 0.1 },
                { x: 0.3, y: 0.1 },
              ],
              value: { measure: "length", metres: 4.2, scale: USABLE_SCALE },
            },
            {
              id: TRACE_2,
              itemId: ITEM_A,
              kind: "surface",
              origin: "drawing",
              points: [
                { x: 0.1, y: 0.2 },
                { x: 0.2, y: 0.2 },
                { x: 0.2, y: 0.3 },
              ],
              value: { measure: "surface", squareMetres: 6.8, scale: USABLE_SCALE },
            },
            {
              id: TRACE_3,
              itemId: ITEM_C,
              kind: "length",
              origin: "hand",
              points: [
                { x: 0.5, y: 0.1 },
                { x: 0.7, y: 0.1 },
              ],
              value: { measure: "length", refused: "Aucune échelle utilisable." },
            },
          ],
        },
      ],
    });

    const result = await readPlanLayers(PROJECT_ID, {
      planLogicalId: PLAN_ID,
      planContentSha256: SHA,
      page: 1,
      planFileId: PLAN_FILE_ID,
    });

    expect(mockReadPlanTraces).toHaveBeenCalledWith(PROJECT_ID, {
      planLogicalId: PLAN_ID,
      planContentSha256: SHA,
      itemId: null,
    });

    // takeoff_item_geometries has primary key takeoff_item_id (no id column)
    expect(readAllCalls).toContainEqual({
      table: "takeoff_item_geometries",
      options: { primaryKey: "takeoff_item_id" },
    });

    expect(result.items).toEqual([
      {
        itemId: ITEM_A,
        label: "Cloisons BA13",
        expectedUnit: "ml",
        countMarks: 0,
        retainedCountMarks: 0,
        lengthTraceCount: 1,
        lengthM: 4.2,
        surfaceTraceCount: 1,
        surfaceM2: 6.8,
      },
      {
        itemId: ITEM_C,
        label: "Gaine technique",
        expectedUnit: "ml",
        countMarks: 0,
        retainedCountMarks: 0,
        lengthTraceCount: 1,
        lengthM: null,
        surfaceTraceCount: 0,
        surfaceM2: null,
      },
      {
        itemId: ITEM_B,
        label: "Prises 16A",
        expectedUnit: "u",
        countMarks: 1,
        retainedCountMarks: 1,
        lengthTraceCount: 0,
        lengthM: null,
        surfaceTraceCount: 0,
        surfaceM2: null,
      },
    ]);

    expect(result.traces).toHaveLength(3);
    expect(result.traces.find((t) => t.id === TRACE_1)?.value).toEqual({ value: 4.2, unit: "m" });
    expect(result.traces.find((t) => t.id === TRACE_2)?.value).toEqual({ value: 6.8, unit: "m2" });
    expect(result.traces.find((t) => t.id === TRACE_3)?.value).toBeNull();
    expect(result.countMarks).toHaveLength(1);
    expect(result.countMarks[0]?.answerId).toBe(ANSWER_B_CUR);
    expect(result.rooms).toHaveLength(1);
    expect(result.rooms[0]).toMatchObject({
      itemId: ROOM_ITEM_1,
      designation: "Séjour",
      finishTag: "Parquet",
      areaM2: 24.5,
    });
    expect(result.rooms[0]!.points[1]!.x).toBeCloseTo(0.5, 4);
    expect(result.rooms[0]!.points[2]!.y).toBeCloseTo(0.25, 4);
    expect(result.truncated).toEqual({ countMarks: false, rooms: false });

    // The rooms read the page's size, rotation and scale from its reading, never the whole reading.
    const pages = chunkReads.find((read) => read.table === "takeoff_vector_pages")!;
    expect(pages.columns).toContain("size_pt:reading->size_pt");
    expect(pages.columns).not.toMatch(/(^|,\s*)reading(\s*,|$)/u);
    // The labels: the latest list first, then the item it no longer holds in the earlier one.
    expect(chunkReads.filter((read) => read.table === "takeoff_list_revision_entries").map((read) => [read.eqs.revision_id,
      [...read.ins.item_id!].sort()])).toEqual([[REV_2, [ITEM_A, ITEM_B, ITEM_C].sort()], [REV_1, [ITEM_B]]]);
  });

  it("looks up the labels of items withdrawn from the latest list in the earlier revisions together, newest first", async () => {
    const revisions = [1, 2, 3, 4, 5].map((n) => ({ id: `90000000-0000-4000-8000-00000000000${n}`, revision: n }));
    const { supabase, chunkReads } = createMockSupabase({
      countPage: null,
      tableRows: {
        takeoff_item_answers: () => [],
        takeoff_list_revisions: () => revisions,
        // ITEM_A only in revisions 1 and 2, ITEM_B in revision 1, ITEM_C in the latest.
        takeoff_list_revision_entries: (state) => {
          const n = revisions.find((rev) => rev.id === state.eqs.revision_id)!.revision;
          return [
            ...(n <= 2 ? [{ item_id: ITEM_A, label: `Cloisons indice ${n}`, expected_unit: "ml" }] : []),
            ...(n === 1 ? [{ item_id: ITEM_B, label: "Prises 16A", expected_unit: "u" }] : []),
            ...(n === 5 ? [{ item_id: ITEM_C, label: "Gaine technique", expected_unit: "ml" }] : []),
          ].filter((entry) => (state.ins.item_id ?? []).includes(entry.item_id));
        },
      },
    });
    mockRequireAffaireAccess.mockResolvedValue({ context: { supabase, tenantId: TENANT_ID }, project: { id: PROJECT_ID } });
    // Each read of a revision's entries takes a turn of the event loop: how many are asked before the first answers.
    const answerAtOnce = mockReadAllRowsInChunks.getMockImplementation()!;
    const entries = { inFlight: 0, most: 0 };
    mockReadAllRowsInChunks.mockImplementation(async (ids: readonly unknown[], factory: (chunk: readonly unknown[]) => { __state: MockQueryState },
      options?: unknown) => {
      if (factory(ids).__state.table !== "takeoff_list_revision_entries") return answerAtOnce(ids, factory, options);
      entries.inFlight += 1;
      entries.most = Math.max(entries.most, entries.inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      entries.inFlight -= 1;
      return answerAtOnce(ids, factory, options);
    });
    const trace = (id: string, itemId: string) => ({ id, itemId, kind: "length", origin: "hand",
      points: [{ x: 0.1, y: 0.1 }, { x: 0.3, y: 0.1 }], value: { measure: "length", metres: 1, scale: USABLE_SCALE } });
    mockReadPlanTraces.mockResolvedValue({ pages: [{ page: 1, geometry: { width: 1000, height: 800, rotation: 0 },
      traces: [trace(TRACE_1, ITEM_A), trace(TRACE_2, ITEM_B), trace(TRACE_3, ITEM_C)] }] });

    const result = await readPlanLayers(PROJECT_ID, { planLogicalId: PLAN_ID, planContentSha256: SHA, page: 1, planFileId: null });
    expect(Object.fromEntries(result.items.map((item) => [item.itemId, item.label]))).toEqual({
      [ITEM_A]: "Cloisons indice 2", [ITEM_B]: "Prises 16A", [ITEM_C]: "Gaine technique" });
    // The latest list, then the four earlier revisions in one go, for the two items it no longer holds.
    expect(chunkReads.filter((read) => read.table === "takeoff_list_revision_entries").map((read) => read.eqs.revision_id))
      .toEqual([revisions[4]!.id, revisions[3]!.id, revisions[2]!.id, revisions[1]!.id, revisions[0]!.id]);
    expect(entries.most).toBe(4);
  });

  it("tolerates TAKEOFF_TRACES_NOT_FOUND and still returns count marks", async () => {
    const { supabase } = createMockSupabase({
      countPage: { id: COUNT_PAGE_ID, plan_file_id: PLAN_FILE_ID, width: 1000, height: 800, rotation: 0 },
      attributions: [
        {
          mark_id: MARK_1,
          answer_id: ANSWER_B_CUR,
          state: "proposed",
          mark: { id: MARK_1, x: 0.25, y: 0.75, origin: "machine" },
        },
      ],
      tableRows: {
        takeoff_item_answers: () => [
          {
            id: ANSWER_B_CUR,
            item_id: ITEM_B,
            plan_file_id: PLAN_FILE_ID,
            plan_content_sha256: SHA,
            reading_revision: 1,
          },
        ],
        takeoff_list_revisions: () => [],
      },
    });
    mockRequireAffaireAccess.mockResolvedValue({
      context: { supabase, tenantId: TENANT_ID },
      project: { id: PROJECT_ID },
    });
    mockReadPlanTraces.mockRejectedValue(Object.assign(new Error("missing"), { code: "TAKEOFF_TRACES_NOT_FOUND" }));

    const result = await readPlanLayers(PROJECT_ID, {
      planLogicalId: PLAN_ID,
      planContentSha256: SHA,
      page: 1,
    });

    expect(result.traces).toEqual([]);
    expect(result.countMarks).toHaveLength(1);
    expect(result.items[0]?.label).toBe("Poste sans libellé");
  });

  it("paginates count marks in batches <= 500 past PostgREST max_rows, sets truncated, and rejects unverified scale pages", async () => {
    const manyAttributions = Array.from({ length: PLAN_LAYERS_LIMITS.countMarksPerPage + 5 }, (_, index) => ({
      mark_id: `e0000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      answer_id: ANSWER_B_CUR,
      state: "retained" as const,
      mark: {
        id: `e0000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
        x: 0.5,
        y: 0.5,
        origin: "machine" as const,
      },
    }));

    const { supabase, rangeCalls } = createMockSupabase({
      countPage: { id: COUNT_PAGE_ID, plan_file_id: PLAN_FILE_ID, width: 1000, height: 800, rotation: 0 },
      attributions: manyAttributions,
      tableRows: {
        takeoff_item_answers: () => [
          {
            id: ANSWER_B_CUR,
            item_id: ITEM_B,
            plan_file_id: PLAN_FILE_ID,
            plan_content_sha256: SHA,
            reading_revision: 1,
          },
        ],
        takeoff_list_revisions: () => [],
        takeoff_vector_pages: () => [
          {
            id: VP_ID,
            job_id: JOB_ID,
            plan_file_id: PLAN_FILE_ID,
            source_page: 1,
            ...roomGeometry(validVectorReading({
              scale: {
                status: "unverified",
                denominator: null,
                reason: "ambiguous_scale",
                cartouche: null,
                format: { cartouche: null, page_mm: [352.78, 282.22], matches: null },
                cotes: [],
                calibration: null,
              },
            })),
          },
        ],
        takeoff_jobs: () => [
          {
            id: JOB_ID,
            plan_set_id: PLAN_SET_ID,
            status: "completed",
            created_at: "2026-12-08T08:00:00Z",
            sources: [
              {
                document_id: PLAN_FILE_ID,
                kind: "plan",
                active: true,
                confirmed: true,
                plan_set_id: PLAN_SET_ID,
                content_hash: SHA,
              },
            ],
          },
        ],
      },
    });
    mockRequireAffaireAccess.mockResolvedValue({
      context: { supabase, tenantId: TENANT_ID },
      project: { id: PROJECT_ID },
    });
    mockReadPlanTraces.mockResolvedValue({ pages: [] });

    const result = await readPlanLayers(PROJECT_ID, {
      planLogicalId: PLAN_ID,
      planContentSha256: SHA,
      page: 1,
      planFileId: PLAN_FILE_ID,
    });

    expect(rangeCalls).toEqual([
      [0, 499],
      [500, 999],
      [1000, 1499],
      [1500, 1500],
    ]);
    expect(result.countMarks).toHaveLength(PLAN_LAYERS_LIMITS.countMarksPerPage);
    expect(result.truncated.countMarks).toBe(true);
    expect(result.rooms).toEqual([]);
  });
});
