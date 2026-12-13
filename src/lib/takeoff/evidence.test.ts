import { describe, expect, it, vi } from "vitest";

// Pagination faults are covered with the real SDK in read-all.test.ts.
vi.mock("@/lib/supabase/read-all", () => import("@/test/complete-reads-fixture"));


import {
  mapActiveLineEvidenceRowsToProofs,
  mapTakeoffLineEvidencePanel,
  syncTakeoffLineEvidences,
} from "@/lib/takeoff/evidence";
import {
  normalizeEvidenceRow,
  normalizeProofRow,
  normalizeSyncRow,
  prepareTakeoffLineEvidenceSync,
} from "@/lib/takeoff/evidence-preparation";
import type { TakeoffDpgfComparisonRow } from "@/lib/takeoff/types";

const TENANT_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const VERSION_ID = "44444444-4444-4444-8444-444444444444";
const JOB_ID = "55555555-5555-4555-8555-555555555555";
const LINE_ID = "66666666-6666-4666-8666-666666666666";
const USER_ID = "11111111-1111-4111-8111-111111111111";

type QueryResult = { data: unknown; error: unknown };

function createEvidenceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "evidence-active",
    created_at: "2026-08-19T08:00:00.000Z",
    tenant_id: TENANT_ID,
    project_id: PROJECT_ID,
    version_id: VERSION_ID,
    takeoff_job_id: JOB_ID,
    estimate_item_id: LINE_ID,
    fingerprint: '{"type":"dpgf"}',
    evidence_type: "dpgf",
    evidence_kind: "fact",
    label: "Collecteur cuivre",
    source_label: "DPGF dpgf.xlsx",
    source_file_name: "dpgf.xlsx",
    source_page: 2,
    confidence_score: 0.91,
    note: "Ligne source 2",
    source_record_table: "estimate_items",
    source_record_id: LINE_ID,
    payload: { position: 1 },
    author_user_id: USER_ID,
    invalidated_at: null,
    invalidated_by: null,
    invalidation_reason: null,
    supersedes_evidence_id: null,
    ...overrides,
  };
}

function createSelectBuilder(result: QueryResult) {
  const builder = {
    eq: vi.fn(),
    in: vi.fn(),
    is: vi.fn(),
    order: vi.fn(async () => result),
    then: ((onfulfilled, onrejected) =>
      Promise.resolve(result).then(onfulfilled, onrejected)) as Promise<QueryResult>["then"],
  };
  builder.eq.mockReturnValue(builder);
  builder.in.mockReturnValue(builder);
  builder.is.mockReturnValue(builder);
  return builder;
}

function createUpdateBuilder(result: QueryResult) {
  const builder = {
    eq: vi.fn(),
    in: vi.fn(async () => result),
  };
  builder.eq.mockReturnValue(builder);
  return builder;
}

function createComparisonRow(
  overrides: Partial<TakeoffDpgfComparisonRow> = {},
): TakeoffDpgfComparisonRow {
  return {
    line_id: LINE_ID,
    line_label: "Collecteur cuivre",
    dpgf: {
      estimate_item_id: LINE_ID,
      title: "Collecteur cuivre",
      description: "DN20",
      quantity: 4,
      unit: "u",
      source_page: 2,
      source_file_name: "dpgf.xlsx",
      position: 1,
    },
    linked_takeoff_items: [
      {
        item_id: "takeoff-1",
        designation: "Collecteur",
        quantity: 4,
        unit: "u",
        source_page: 5,
        source_file_name: "plans.pdf",
        confidence: 0.88,
        evidence: "Zone A",
        metadata: { lot: "plomberie" },
      },
    ],
    dpgf_quantity: 4,
    takeoff_quantity: 4,
    quantity_unit: "u",
    matching_score: 0.9,
    confidence_score: 0.88,
    review_status: "reliable_match",
    proofs: [],
    suggested_decision: null,
    applied_decision: null,
    delta_absolute: 0,
    delta_percent: 0,
    is_exception: false,
    manual_link_count: 0,
    matched_by: "auto",
    risk: null,
    ...overrides,
  };
}

describe("evidence projections", () => {
  it("uses the same displayed proof from all projections and fails on a missing selected field", () => {
    const row = createEvidenceRow();
    const [shown, sync, history] = [normalizeProofRow(row), normalizeSyncRow(row), normalizeEvidenceRow(row)];
    expect(mapActiveLineEvidenceRowsToProofs([shown])).toEqual(mapActiveLineEvidenceRowsToProofs([history]));
    expect(mapActiveLineEvidenceRowsToProofs([sync])).toEqual(mapActiveLineEvidenceRowsToProofs([history]));
    expect(shown).not.toHaveProperty("payload");
    expect(shown).not.toHaveProperty("fingerprint");
    expect(sync).not.toHaveProperty("tenant_id");
    expect(() => normalizeProofRow({ ...row, label: undefined })).toThrow();
    expect(() => normalizeSyncRow({ ...row, fingerprint: "" })).toThrow();
    expect(() => normalizeEvidenceRow({ ...row, project_id: null })).toThrow();
    expect(() => normalizeProofRow(null)).toThrow();
  });
});

describe("mapActiveLineEvidenceRowsToProofs", () => {
  it("keeps active rows and drops invalidated history", () => {
    const proofs = mapActiveLineEvidenceRowsToProofs([
      createEvidenceRow(),
      createEvidenceRow({
        id: "evidence-old",
        invalidated_at: "2026-08-19T09:00:00.000Z",
        invalidation_reason: "snapshot_replaced",
        label: "Ancien collecteur",
      }),
    ] as never);

    expect(proofs).toEqual([
      {
        proof_id: "evidence-active",
        type: "dpgf",
        kind: "fact",
        label: "Collecteur cuivre",
        source: "DPGF dpgf.xlsx",
        confidence_score: 0.91,
        note: "Ligne source 2",
      },
    ]);
  });
});

describe("listTakeoffLineEvidenceRows and panel mapping", () => {

  it("maps persisted rows and author names into active evidence and history", async () => {
    const replaced = createEvidenceRow({
      id: "evidence-old",
      created_at: "2026-08-19T07:00:00.000Z",
      fingerprint: '{"type":"dpgf","rev":1}',
      invalidated_at: "2026-08-19T08:00:00.000Z",
      invalidated_by: USER_ID,
      invalidation_reason: "snapshot_replaced",
    });
    const active = createEvidenceRow({
      id: "evidence-active",
      supersedes_evidence_id: "evidence-old",
    });
    const evidenceBuilder = createSelectBuilder({
      data: [active, replaced],
      error: null,
    });
    const profilesBuilder = createSelectBuilder({
      data: [{ id: USER_ID, full_name: "Ada Lovelace" }],
      error: null,
    });
    const from = vi.fn((table: string) => {
      if (table === "estimate_line_evidences") {
        return { select: vi.fn(() => evidenceBuilder) };
      }
      if (table === "profiles") {
        return { select: vi.fn(() => profilesBuilder) };
      }
      throw new Error(`Unexpected table: ${table}`);
    });

    const panel = await mapTakeoffLineEvidencePanel({
      supabase: { from } as never,
      tenantId: TENANT_ID,
      versionId: VERSION_ID,
      jobId: JOB_ID,
      lineId: LINE_ID,
    });

    expect(evidenceBuilder.eq).toHaveBeenCalledWith("tenant_id", TENANT_ID);
    expect(evidenceBuilder.eq).toHaveBeenCalledWith("version_id", VERSION_ID);
    expect(evidenceBuilder.eq).toHaveBeenCalledWith("takeoff_job_id", JOB_ID);
    expect(evidenceBuilder.in).toHaveBeenCalledWith("estimate_item_id", [LINE_ID]);
    expect(evidenceBuilder.is).not.toHaveBeenCalled();
    expect(panel).toMatchObject({
      line_id: LINE_ID,
      version_id: VERSION_ID,
      job_id: JOB_ID,
    });
    expect(panel.evidences).toEqual([
      expect.objectContaining({
        evidence_id: "evidence-active",
        status: "active",
        author_name: "Ada Lovelace",
        supersedes_evidence_id: "evidence-old",
      }),
    ]);
    expect(panel.history).toEqual([
      expect.objectContaining({
        evidence_id: "evidence-old",
        status: "replaced",
        replaced_by_evidence_id: "evidence-active",
      }),
    ]);
  });
});

describe("syncTakeoffLineEvidences", () => {
  it("invalidates stale fingerprints and inserts the replacement snapshot", async () => {
    const existing = createEvidenceRow({
      id: "evidence-old",
      fingerprint: '{"stale":true}',
    });
    const selectBuilder = createSelectBuilder({ data: [existing], error: null });
    const updateBuilder = createUpdateBuilder({ data: null, error: null });
    const insert = vi.fn(async () => ({ error: null }));
    const update = vi.fn(() => updateBuilder);
    const from = vi.fn(() => ({
      select: vi.fn(() => selectBuilder),
      update,
      insert,
    }));

    await syncTakeoffLineEvidences({
      supabase: { from } as never,
      tenantId: TENANT_ID,
      userId: USER_ID,
      projectId: PROJECT_ID,
      versionId: VERSION_ID,
      jobId: JOB_ID,
      rows: [createComparisonRow()],
    });

    expect(selectBuilder.eq).toHaveBeenCalledWith("tenant_id", TENANT_ID);
    expect(selectBuilder.eq).toHaveBeenCalledWith("version_id", VERSION_ID);
    expect(selectBuilder.eq).toHaveBeenCalledWith("takeoff_job_id", JOB_ID);
    expect(selectBuilder.in).toHaveBeenCalledWith("estimate_item_id", [LINE_ID]);
    expect(selectBuilder.is).toHaveBeenCalledWith("invalidated_at", null);
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        invalidated_by: USER_ID,
        invalidation_reason: "snapshot_replaced",
      }),
    );
    expect(updateBuilder.in).toHaveBeenCalledWith("id", ["evidence-old"]);
    expect(insert).toHaveBeenCalledTimes(1);
    const inserted = (insert.mock.calls as unknown as Array<
      [Array<Record<string, unknown>>]
    >)[0]?.[0] ?? [];
    expect(inserted.some((row) => row.evidence_type === "dpgf")).toBe(true);
    expect(inserted.some((row) => row.evidence_type === "takeoff")).toBe(true);
    expect(inserted.some((row) => row.evidence_type === "plan_zone")).toBe(true);
    expect(
      inserted.find((row) => row.evidence_type === "dpgf")?.supersedes_evidence_id,
    ).toBe("evidence-old");
  });

  it("does not insert replacement evidence when invalidation fails", async () => {
    const selectBuilder = createSelectBuilder({
      data: [createEvidenceRow({ fingerprint: "stale" })],
      error: null,
    });
    const updateBuilder = createUpdateBuilder({
      data: null,
      error: { code: "XX000", message: "Invalidation failed" },
    });
    const insert = vi.fn(async () => ({ error: null }));
    const from = vi.fn(() => ({
      select: vi.fn(() => selectBuilder),
      update: vi.fn(() => updateBuilder),
      insert,
    }));

    await expect(syncTakeoffLineEvidences({
      supabase: { from } as never,
      tenantId: TENANT_ID,
      userId: USER_ID,
      projectId: PROJECT_ID,
      versionId: VERSION_ID,
      jobId: JOB_ID,
      rows: [createComparisonRow()],
    })).rejects.toThrow("Impossible d'invalider les preuves obsoletes.");
    expect(updateBuilder.eq).toHaveBeenCalledWith("tenant_id", TENANT_ID);
    expect(insert).not.toHaveBeenCalled();
  });
});

describe("prepareTakeoffLineEvidenceSync", () => {
  const context = {
    tenantId: TENANT_ID,
    userId: USER_ID,
    projectId: PROJECT_ID,
    versionId: VERSION_ID,
    jobId: JOB_ID,
    now: "2026-10-28T10:00:00.000Z",
  };

  it("reuses a price formatter per currency without changing stored prices or fingerprints", () => {
    const currencies = ["EUR", "USD", " ", "EUR", "USD"];
    const rows = currencies.map((_, i) => createComparisonRow({ line_id: "line-" + i }));
    const supplierPriceByEstimateItemId = new Map(rows.map(({ line_id }, i) => [line_id, {
      id: "sku-" + i, currency: currencies[i], unit: "u", unit_price_cents: 123450 + i,
      supplier_sku: null, valid_from: "2026-01-01", valid_to: null, notes: "Barème fictif",
    }]));
    const prices = currencies.map((code, i) => new Intl.NumberFormat("fr-FR", {
      style: "currency", currency: code.trim() || "EUR", minimumFractionDigits: 2, maximumFractionDigits: 2,
    }).format((123450 + i) / 100));
    const format = vi.spyOn(Intl, "NumberFormat");
    try {
      const plan = prepareTakeoffLineEvidenceSync({ ...context, rows, supplierPriceByEstimateItemId, existingRows: [] });
      expect(format).toHaveBeenCalledTimes(2);
      const entries = plan.inserts.filter(row => row.evidence_type === "price_source");
      expect(entries.map(entry => entry.fingerprint)).toEqual(prices.map((price, i) => JSON.stringify({
        kind: "fact", label: "Prix fournisseur selectionne", price_note: price,
        supplier_price_id: "sku-" + i, type: "price_source",
      })));
      expect(entries.map(entry => entry.note)).toEqual(prices.map(price => price + " / u - Barème fictif"));
    } finally {
      format.mockRestore();
    }
  });

  it("keeps a formula fingerprint canonical and links replacements to their own line", () => {
    const source = createComparisonRow().linked_takeoff_items[0];
    const rows = ["line-a", "line-b"].map(line_id => createComparisonRow({
      line_id, takeoff_quantity: 8,
      linked_takeoff_items: [{ ...source, item_id: "takeoff-2" }, source],
    }));
    const prepare = (existingRows: ReturnType<typeof normalizeEvidenceRow>[]) =>
      prepareTakeoffLineEvidenceSync({ ...context, rows, existingRows });
    const first = prepare([]);
    const existing = first.inserts.map((entry, i) => normalizeEvidenceRow({ ...entry, id: "proof-" + i }));
    const formulas = existing.filter(row => row.evidence_type === "formula");
    expect(formulas.map(row => row.fingerprint)).toEqual(rows.map(({ line_id }) => JSON.stringify({
      kind: "inference", line_id, linked_takeoff_item_ids: ["takeoff-1", "takeoff-2"],
      quantity_unit: "u", takeoff_quantity: 8, type: "formula",
    })));
    rows.forEach(row => row.takeoff_quantity = 9);
    const changed = prepare(existing);
    expect(changed.invalidateIds).toEqual(formulas.map(row => row.id));
    expect(changed.inserts.map(entry => entry.supersedes_evidence_id)).toEqual(changed.invalidateIds);
  });

  it("uses the explicit snapshot time while keeping the human decision date", () => {
    const decidedAt = "2026-10-27T12:00:00.000Z";
    const row = createComparisonRow({
      applied_decision: {
        id: "decision-1",
        tenant_id: TENANT_ID,
        version_id: VERSION_ID,
        takeoff_job_id: JOB_ID,
        estimate_item_id: LINE_ID,
        decision: "manual_fix",
        reason: "Quantité vérifiée sur le plan",
        review_reference: "line-1",
        line_label: "Collecteur cuivre",
        line_position: 1,
        source_file_name: "dpgf.xlsx",
        source_page: 2,
        decided_at: decidedAt,
        updated_at: decidedAt,
        decided_by: USER_ID,
        source: "current_version",
        carried_over_from_version_id: null,
        carried_over_from_version_number: null,
      },
    });
    const plan = prepareTakeoffLineEvidenceSync({
      ...context,
      rows: [row],
      existingRows: [],
    });

    expect(plan.inserts.filter((entry) => entry.evidence_type !== "comment")
      .every((entry) => entry.created_at === context.now)).toBe(true);
    expect(plan.inserts.find((entry) => entry.evidence_type === "comment"))
      .toMatchObject({ created_at: decidedAt, author_user_id: USER_ID });
    expect(prepareTakeoffLineEvidenceSync({
      ...context,
      rows: [row],
      existingRows: [],
    })).toEqual(plan);
  });

  it("keeps existing fingerprints when only the snapshot time changes", () => {
    const rows = [createComparisonRow()];
    const first = prepareTakeoffLineEvidenceSync({
      ...context,
      rows,
      existingRows: [],
    });
    const existingRows = first.inserts.map((entry, index) => normalizeEvidenceRow({
      ...entry,
      id: `evidence-${index}`,
      invalidated_at: null,
      invalidated_by: null,
      invalidation_reason: null,
    }));
    const second = prepareTakeoffLineEvidenceSync({
      ...context,
      now: "2026-10-28T11:00:00.000Z",
      rows,
      existingRows,
    });

    expect(second.invalidateIds).toEqual([]);
    expect(second.inserts).toEqual([]);
  });

  it("replaces only the changed source for the selected line", () => {
    const row = createComparisonRow();
    const first = prepareTakeoffLineEvidenceSync({
      ...context,
      rows: [row],
      existingRows: [],
    });
    const existingRows = first.inserts.map((entry) => normalizeEvidenceRow({
      ...entry,
      id: `evidence-${entry.evidence_type}`,
      invalidated_at: null,
      invalidated_by: null,
      invalidation_reason: null,
    }));
    existingRows.push(normalizeEvidenceRow(createEvidenceRow({
      id: "evidence-other-line",
      estimate_item_id: "other-line",
    })));
    const before = structuredClone(existingRows);
    const plan = prepareTakeoffLineEvidenceSync({
      ...context,
      rows: [{
        ...row,
        linked_takeoff_items: row.linked_takeoff_items.map((item) => ({
          ...item,
          designation: "Collecteur corrigé",
        })),
      }],
      existingRows,
    });

    expect(plan.invalidateIds).toEqual(["evidence-takeoff"]);
    expect(plan.invalidation).toEqual({
      invalidated_at: context.now,
      invalidated_by: USER_ID,
      invalidation_reason: "snapshot_replaced",
    });
    expect(plan.inserts).toEqual([expect.objectContaining({
      evidence_type: "takeoff",
      estimate_item_id: LINE_ID,
      label: "Collecteur corrigé",
      supersedes_evidence_id: "evidence-takeoff",
    })]);
    expect(existingRows).toEqual(before);
  });
});
