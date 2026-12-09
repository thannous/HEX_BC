import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/affaires/access-server", () => ({ requireAffaireAccess: vi.fn() }));
vi.mock("@/lib/takeoff/job-read-server", () => ({ getAuthenticatedTakeoffContext: vi.fn(async () => ({})) }));
vi.mock("@/lib/takeoff/plan-traces/server", () => ({
  readPlanTraces: vi.fn(),
  editPlanTraces: vi.fn(),
}));

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { conflict } from "@/lib/http/api-error";
import { PLAN_TRACE_EDIT_REFUSALS, type PlanTracesView } from "@/lib/takeoff/plan-traces/api-contracts";
import { planTraceRevisionTransferPreviewSchema } from "@/lib/takeoff/plan-traces/revision-transfer-contracts";
import {
  applyPlanTracesRevisionTransfer,
  deriveTransferBatchIntentKey,
  readPlanTracesRevisionTransfer,
} from "@/lib/takeoff/plan-traces/revision-transfer-server";
import { editPlanTraces, readPlanTraces } from "@/lib/takeoff/plan-traces/server";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TENANT = "77777777-7777-4777-8777-777777777777";
const MEMBER = "22222222-2222-4222-8222-222222222222";
const SOURCE_PLAN = "a0000000-0000-4000-8000-000000000001";
const TARGET_PLAN = "a0000000-0000-4000-8000-000000000002";
const SOURCE_FILE = "b0000000-0000-4000-8000-000000000001";
const TARGET_FILE = "b0000000-0000-4000-8000-000000000002";
const ITEM_1 = "d0000000-0000-4000-8000-000000000001";
const ITEM_2 = "d0000000-0000-4000-8000-000000000002";
const TRACE_1 = "e0000000-0000-4000-8000-000000000001";
const TRACE_2 = "e0000000-0000-4000-8000-000000000002";
const REV_ID = "c0000000-0000-4000-8000-000000000001";
const JOB_APPLIED = "f0000000-0000-4000-8000-000000000001";
const SOURCE_SHA = "a".repeat(64);
const TARGET_SHA = "b".repeat(64);
const TIME = "2026-12-08T10:00:00Z";

const GEOMETRY = {
  version: 1 as const,
  view_box: [0, 0, 1000, 800] as [number, number, number, number],
  rotation: 0 as const,
  user_unit: 1,
  width: 1000,
  height: 800,
};

type Filter = { op: "eq" | "in"; col: string; val: unknown };

let tables: Record<string, Array<Record<string, unknown>>>;

function makeClient() {
  const from = (table: string) => {
    const filters: Filter[] = [];
    let limitCount: number | null = null;
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.eq = (col: string, val: unknown) => {
      filters.push({ op: "eq", col, val });
      return builder;
    };
    builder.in = (col: string, val: unknown[]) => {
      filters.push({ op: "in", col, val });
      return builder;
    };
    builder.order = () => builder;
    builder.range = () => builder;
    builder.limit = (n: number) => {
      limitCount = n;
      return builder;
    };
    builder.then = (resolve: (value: unknown) => unknown) => {
      let rows = [...(tables[table] ?? [])].filter((row) =>
        filters.every((f) =>
          f.op === "eq" ? row[f.col] === f.val : (f.val as unknown[]).includes(row[f.col]),
        ),
      );
      if (limitCount !== null) rows = rows.slice(0, limitCount);
      return Promise.resolve({ data: rows, error: null, count: rows.length }).then(resolve);
    };
    return builder;
  };
  return { from };
}

function makeView(
  planLogicalId: string,
  planContentSha256: string,
  pages: PlanTracesView["pages"],
  sentItemIds: string[] = [],
  edit: PlanTracesView["edit"] = { allowed: true, reason: null },
): PlanTracesView {
  return {
    planLogicalId,
    planContentSha256,
    itemId: null,
    pages,
    totals: [],
    sentItemIds,
    edit,
    viewerId: MEMBER,
    names: {},
    postes: {},
  };
}

const sourceView = () =>
  makeView(SOURCE_PLAN, SOURCE_SHA, [
    {
      page: 1,
      revision: 3,
      planFileId: SOURCE_FILE,
      planGeneration: "A",
      geometry: GEOMETRY,
      size: { width: 1000, height: 800 },
      scale: null,
      handScale: null,
      traces: [
        {
          id: TRACE_1,
          itemId: ITEM_1,
          kind: "length",
          origin: "hand",
          points: [
            { x: 0.1, y: 0.2 },
            { x: 0.4, y: 0.2 },
          ],
          createdBy: MEMBER,
          createdAt: TIME,
          value: {
            measure: "length",
            metres: 15,
            scale: { usable: true, denominator: 50, provenance: { kind: "page", status: "verified" } },
          },
        },
        {
          id: TRACE_2,
          itemId: ITEM_2,
          kind: "surface",
          origin: "drawing",
          points: [
            { x: 0.2, y: 0.3 },
            { x: 0.5, y: 0.3 },
            { x: 0.5, y: 0.6 },
            { x: 0.2, y: 0.6 },
          ],
          createdBy: MEMBER,
          createdAt: TIME,
          value: {
            measure: "surface",
            squareMetres: 24,
            scale: { usable: true, denominator: 50, provenance: { kind: "hand" } },
          },
        },
      ],
    },
  ]);

beforeEach(() => {
  vi.clearAllMocks();
  tables = {
    takeoff_count_pages: [
      {
        id: "10000000-0000-4000-8000-000000000001",
        tenant_id: TENANT,
        project_id: PROJECT,
        plan_logical_id: SOURCE_PLAN,
        plan_file_id: SOURCE_FILE,
        plan_generation: "A",
        plan_content_sha256: SOURCE_SHA,
        page: 1,
      },
      // Target page already registered by counted marks (without a trace state yet)
      {
        id: "10000000-0000-4000-8000-000000000002",
        tenant_id: TENANT,
        project_id: PROJECT,
        plan_logical_id: TARGET_PLAN,
        plan_file_id: TARGET_FILE,
        plan_generation: "B",
        plan_content_sha256: TARGET_SHA,
        page: 1,
        geometry_version: 1,
        view_box: [0, 0, 1000, 800],
        rotation: 0,
        user_unit: 1,
        width: 1000,
        height: 800,
      },
    ],
    takeoff_list_revisions: [
      { id: "c0000000-0000-4000-8000-000000000000", tenant_id: TENANT, project_id: PROJECT, revision: 1 },
      { id: "c0000000-0000-4000-8000-000000000009", tenant_id: TENANT, project_id: PROJECT, revision: 2 },
      { id: REV_ID, tenant_id: TENANT, project_id: PROJECT, revision: 3 },
    ],
    takeoff_list_revision_entries: [
      {
        revision_id: REV_ID,
        tenant_id: TENANT,
        project_id: PROJECT,
        item_id: ITEM_1,
        label: "Tube cuivre DN22",
        expected_unit: "ml",
      },
      {
        revision_id: "c0000000-0000-4000-8000-000000000000",
        tenant_id: TENANT,
        project_id: PROJECT,
        item_id: ITEM_2,
        label: "Ancien libellé chape",
        expected_unit: "m²",
      },
      {
        revision_id: "c0000000-0000-4000-8000-000000000009",
        tenant_id: TENANT,
        project_id: PROJECT,
        item_id: ITEM_2,
        label: "Chape local technique",
        expected_unit: "m²",
      },
    ],
    takeoff_item_answers: [
      {
        id: "20000000-0000-4000-8000-000000000001",
        tenant_id: TENANT,
        project_id: PROJECT,
        item_id: ITEM_2,
        job_id: JOB_APPLIED,
        plan_logical_id: TARGET_PLAN,
        plan_file_id: TARGET_FILE,
        plan_generation: "B",
        plan_content_sha256: TARGET_SHA,
        comparison_only: false,
        reading_revision: 1,
        published_at: TIME,
      },
    ],
    takeoff_item_send_parts: [],
    takeoff_jobs: [{ id: JOB_APPLIED, tenant_id: TENANT, project_id: PROJECT, status: "applied" }],
  };

  vi.mocked(requireAffaireAccess).mockResolvedValue({
    context: { supabase: makeClient(), tenantId: TENANT, userId: MEMBER, tenantRole: "engineer" },
    project: {
      id: PROJECT,
      tenant_id: TENANT,
      user_id: MEMBER,
      name: "Affaire fictive",
      reference: null,
      client_name: null,
      is_archived: false,
    },
  } as never);

  vi.mocked(readPlanTraces).mockImplementation(async (_projectId, query) => {
    if (query.planContentSha256 === SOURCE_SHA) return sourceView();
    return makeView(TARGET_PLAN, TARGET_SHA, []);
  });
});

describe("readPlanTracesRevisionTransfer", () => {
  it("reads source traces with labels (including earlier list revision fallback) and resolves sealed target copy + sent items", async () => {
    const preview = await readPlanTracesRevisionTransfer(PROJECT, {
      sourceSha256: SOURCE_SHA,
      sourcePage: 1,
      targetSha256: TARGET_SHA,
      targetPage: 1,
      targetDocumentId: TARGET_PLAN,
    });

    expect(planTraceRevisionTransferPreviewSchema.parse(preview)).toEqual(preview);
    expect(preview.sourceTraces).toHaveLength(2);
    expect(preview.sourceTraces[0]).toMatchObject({
      id: TRACE_1,
      itemId: ITEM_1,
      itemLabel: "Tube cuivre DN22",
      expectedUnit: "ml",
    });
    expect(preview.sourceTraces[1]).toMatchObject({
      id: TRACE_2,
      itemId: ITEM_2,
      itemLabel: "Chape local technique",
      expectedUnit: "m²",
    });
    expect(preview.target).toMatchObject({
      planLogicalId: TARGET_PLAN,
      planFileId: TARGET_FILE,
      planGeneration: "B",
      planContentSha256: TARGET_SHA,
      page: 1,
      seenRevision: 0,
      registeredGeometry: GEOMETRY,
      scale: null,
      handScale: null,
      existingTraces: [],
      sentItemIds: [ITEM_2],
      edit: { allowed: true, reason: null },
    });
  });

  it("returns target: null when targetDocumentId has no sealed answer even if another document shares the same bytes", async () => {
    const otherDocumentId = "a0000000-0000-4000-8000-000000000099";
    const preview = await readPlanTracesRevisionTransfer(PROJECT, {
      sourceSha256: SOURCE_SHA,
      sourcePage: 1,
      targetSha256: TARGET_SHA,
      targetPage: 1,
      sourceDocumentId: SOURCE_PLAN,
      targetDocumentId: otherDocumentId,
    });

    expect(preview.sourceTraces).toHaveLength(2);
    expect(preview.target).toBeNull();
  });

  it("scopes source traces to sourceDocumentId when another document shares identical PDF bytes", async () => {
    const duplicateSourcePlan = "a0000000-0000-4000-8000-000000000088";
    tables.takeoff_count_pages.push({
      id: "10000000-0000-4000-8000-000000000088",
      tenant_id: TENANT,
      project_id: PROJECT,
      plan_logical_id: duplicateSourcePlan,
      plan_file_id: "b0000000-0000-4000-8000-000000000088",
      plan_generation: "A",
      plan_content_sha256: SOURCE_SHA,
      page: 1,
    });

    const preview = await readPlanTracesRevisionTransfer(PROJECT, {
      sourceSha256: SOURCE_SHA,
      sourcePage: 1,
      targetSha256: TARGET_SHA,
      targetPage: 1,
      sourceDocumentId: SOURCE_PLAN,
      targetDocumentId: TARGET_PLAN,
    });

    expect(preview.sourceTraces).toHaveLength(2);
    expect(
      vi
        .mocked(readPlanTraces)
        .mock.calls.some(([, query]) => query.planLogicalId === duplicateSourcePlan),
    ).toBe(false);
  });

  it("resolves target vector scale from sealed takeoff_vector_pages when target page has no hand traces yet", async () => {
    const planSetId = "50000000-0000-4000-8000-000000000001";
    const verifiedScale = {
      status: "verified",
      reason: null,
      denominator: 50,
      cartouche: { denominator: 50, text: "1/50", labelled: true },
      format: { cartouche: "A1", page_mm: [841, 594], matches: true },
      cotes: [],
      calibration: null,
    };
    tables.takeoff_jobs = [
      {
        id: JOB_APPLIED,
        tenant_id: TENANT,
        project_id: PROJECT,
        plan_set_id: planSetId,
        status: "applied",
        created_at: TIME,
        sources: [
          {
            document_id: TARGET_FILE,
            kind: "plan",
            active: true,
            confirmed: true,
            plan_set_id: planSetId,
            content_hash: TARGET_SHA,
          },
        ],
      },
    ];
    tables.takeoff_vector_pages = [
      {
        id: "60000000-0000-4000-8000-000000000001",
        tenant_id: TENANT,
        job_id: JOB_APPLIED,
        plan_file_id: TARGET_FILE,
        source_page: 1,
        rotate: 0,
        size: [1000, 800],
        scale: verifiedScale,
      },
    ];

    const preview = await readPlanTracesRevisionTransfer(PROJECT, {
      sourceSha256: SOURCE_SHA,
      sourcePage: 1,
      targetSha256: TARGET_SHA,
      targetPage: 1,
      targetDocumentId: TARGET_PLAN,
    });

    expect(planTraceRevisionTransferPreviewSchema.parse(preview)).toEqual(preview);
    expect(preview.target?.scale).toEqual(verifiedScale);
    expect(preview.target?.handScale).toBeNull();
  });

  it("returns target: null when Indice B is not yet sealed in takeoff_item_answers", async () => {
    tables.takeoff_item_answers = [];
    const preview = await readPlanTracesRevisionTransfer(PROJECT, {
      sourceSha256: SOURCE_SHA,
      sourcePage: 1,
      targetSha256: TARGET_SHA,
      targetPage: 1,
    });

    expect(preview.sourceTraces).toHaveLength(2);
    expect(preview.target).toBeNull();
  });

  it("detects live item send parts as frozen on the target logical plan", async () => {
    tables.takeoff_jobs = [];
    tables.takeoff_item_send_parts = [
      {
        id: "30000000-0000-4000-8000-000000000001",
        tenant_id: TENANT,
        project_id: PROJECT,
        plan_logical_id: TARGET_PLAN,
        item_id: ITEM_1,
        state: "live",
      },
    ];
    const preview = await readPlanTracesRevisionTransfer(PROJECT, {
      sourceSha256: SOURCE_SHA,
      sourcePage: 1,
      targetSha256: TARGET_SHA,
      targetPage: 1,
    });
    expect(preview.target?.sentItemIds).toEqual([ITEM_1]);
  });
});

describe("applyPlanTracesRevisionTransfer", () => {
  const TARGET_PAGE = {
    plan_logical_id: TARGET_PLAN,
    plan_file_id: TARGET_FILE,
    plan_generation: "B",
    plan_content_sha256: TARGET_SHA,
    page: 1,
    geometry: GEOMETRY,
  };

  it("delegates single-batch transfers directly to editPlanTraces with rounded coordinates", async () => {
    const intentKey = "90000000-0000-4000-8000-000000000001";
    vi.mocked(editPlanTraces).mockResolvedValue({ outcome: "applied", revision: 1 });

    const result = await applyPlanTracesRevisionTransfer(PROJECT, {
      intentKey,
      target: TARGET_PAGE,
      seenRevision: 0,
      traces: [
        {
          id: "e1000000-0000-4000-8000-000000000001",
          itemId: ITEM_1,
          kind: "length",
          origin: "hand",
          points: [
            { x: 0.1234567891234, y: 0.2 },
            { x: 0.5, y: 0.2 },
          ],
        },
      ],
    });

    expect(result).toEqual({ outcome: "applied", revision: 1, appliedCount: 1 });
    expect(editPlanTraces).toHaveBeenCalledTimes(1);
    expect(editPlanTraces).toHaveBeenCalledWith(
      PROJECT,
      expect.objectContaining({
        command_version: 1,
        intent_key: intentKey,
        seen_revision: 0,
        gestures: [
          expect.objectContaining({
            type: "add",
            id: "e1000000-0000-4000-8000-000000000001",
            points: [
              { x: 0.123456789, y: 0.2 },
              { x: 0.5, y: 0.2 },
            ],
          }),
        ],
      }),
      { overlapCheck: false },
    );
  });

  it("splits > 50 traces into deterministic batches and chains seen_revision cleanly", async () => {
    const intentKey = "90000000-0000-4000-8000-000000000002";
    const traces = Array.from({ length: 65 }, (_, index) => ({
      id: `e2000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      itemId: ITEM_1,
      kind: "length" as const,
      origin: "hand" as const,
      points: [
        { x: 0.1, y: 0.1 + index * 0.01 },
        { x: 0.2, y: 0.1 + index * 0.01 },
      ],
    }));

    vi.mocked(editPlanTraces)
      .mockResolvedValueOnce({ outcome: "applied", revision: 5 })
      .mockResolvedValueOnce({ outcome: "applied", revision: 6 });

    const result = await applyPlanTracesRevisionTransfer(PROJECT, {
      intentKey,
      target: TARGET_PAGE,
      seenRevision: 4,
      traces,
    });

    expect(result).toEqual({ outcome: "applied", revision: 6, appliedCount: 65 });
    expect(editPlanTraces).toHaveBeenCalledTimes(2);
    expect(vi.mocked(editPlanTraces).mock.calls[0][1]).toMatchObject({
      intent_key: intentKey,
      seen_revision: 4,
    });
    expect(vi.mocked(editPlanTraces).mock.calls[1][1]).toMatchObject({
      intent_key: deriveTransferBatchIntentKey(intentKey, 1),
      seen_revision: 5,
    });
    // Batch intent key derivation is deterministic across retries
    expect(deriveTransferBatchIntentKey(intentKey, 1)).toBe(deriveTransferBatchIntentKey(intentKey, 1));
    expect(deriveTransferBatchIntentKey(intentKey, 1)).not.toBe(intentKey);
  });

  it("stops and returns stale with partial appliedCount when a later batch hits a stale revision", async () => {
    const intentKey = "90000000-0000-4000-8000-000000000003";
    const traces = Array.from({ length: 55 }, (_, index) => ({
      id: `e3000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      itemId: ITEM_1,
      kind: "length" as const,
      origin: "hand" as const,
      points: [
        { x: 0.1, y: 0.1 + index * 0.01 },
        { x: 0.2, y: 0.1 + index * 0.01 },
      ],
    }));

    vi.mocked(editPlanTraces)
      .mockResolvedValueOnce({ outcome: "applied", revision: 2 })
      .mockResolvedValueOnce({ outcome: "stale", revision: 9 });

    const result = await applyPlanTracesRevisionTransfer(PROJECT, {
      intentKey,
      target: TARGET_PAGE,
      seenRevision: 1,
      traces,
    });

    expect(result).toEqual({ outcome: "stale", revision: 9, appliedCount: 50 });
  });

  it("propagates database refusals from editPlanTraces and rejects invalid payloads before writing", async () => {
    vi.mocked(editPlanTraces).mockRejectedValueOnce(
      conflict(PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_PLAN_SENT, undefined, "TAKEOFF_TRACES_PLAN_SENT"),
    );

    await expect(
      applyPlanTracesRevisionTransfer(PROJECT, {
        intentKey: "90000000-0000-4000-8000-000000000004",
        target: TARGET_PAGE,
        seenRevision: 0,
        traces: [
          {
            id: "e4000000-0000-4000-8000-000000000001",
            itemId: ITEM_1,
            kind: "length",
            origin: "hand",
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.2, y: 0.1 },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 409, code: "TAKEOFF_TRACES_PLAN_SENT" });

    // Self-intersecting surface rejected before calling editPlanTraces
    await expect(
      applyPlanTracesRevisionTransfer(PROJECT, {
        intentKey: "90000000-0000-4000-8000-000000000005",
        target: TARGET_PAGE,
        seenRevision: 0,
        traces: [
          {
            id: "e5000000-0000-4000-8000-000000000001",
            itemId: ITEM_1,
            kind: "surface",
            origin: "hand",
            points: [
              { x: 0.1, y: 0.1 },
              { x: 0.5, y: 0.5 },
              { x: 0.5, y: 0.1 },
              { x: 0.1, y: 0.5 },
            ],
          },
        ],
      }),
    ).rejects.toMatchObject({ status: 422, code: "TAKEOFF_TRACES_INVALID" });
    expect(editPlanTraces).toHaveBeenCalledTimes(1);
  });

  it("rejects before executing batch 0 when a trace in a later batch collapses after 9-decimal rounding", async () => {
    const traces = Array.from({ length: 51 }, (_, index) => ({
      id: `e6000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
      itemId: ITEM_1,
      kind: "length" as const,
      origin: "hand" as const,
      points:
        index === 50
          ? [
              { x: 0.5, y: 0.5 },
              { x: 0.5 + 1e-11, y: 0.5 },
            ]
          : [
              { x: 0.1, y: 0.1 + index * 0.01 },
              { x: 0.2, y: 0.1 + index * 0.01 },
            ],
    }));

    await expect(
      applyPlanTracesRevisionTransfer(PROJECT, {
        intentKey: "90000000-0000-4000-8000-000000000006",
        target: TARGET_PAGE,
        seenRevision: 0,
        traces,
      }),
    ).rejects.toMatchObject({ status: 422, code: "TAKEOFF_TRACES_INVALID" });

    expect(editPlanTraces).not.toHaveBeenCalled();
  });
});
