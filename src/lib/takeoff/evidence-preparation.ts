import { unprocessableEntity } from "@/lib/http/api-response";
import type {
  TakeoffDpgfComparisonEvidenceKind,
  TakeoffDpgfComparisonEvidenceType,
  TakeoffDpgfComparisonProof,
  TakeoffDpgfComparisonRow,
  TakeoffLineEvidence,
  TakeoffLineEvidencePanelResponse,
  TakeoffLineEvidenceStatus,
} from "@/lib/takeoff/types";
import { isRecord, asFiniteNumber } from "@/lib/value-guards";

export type SupplierPriceEvidenceRow = {
  id: string;
  supplier_sku: string | null;
  unit: string;
  unit_price_cents: number;
  currency: string;
  valid_from: string;
  valid_to: string | null;
  notes: string | null;
};

export type EvidenceRow = {
  id: string;
  created_at: string;
  tenant_id: string;
  project_id: string;
  version_id: string;
  takeoff_job_id: string;
  estimate_item_id: string;
  fingerprint: string;
  evidence_type: TakeoffDpgfComparisonEvidenceType | "price_source";
  evidence_kind: TakeoffDpgfComparisonEvidenceKind;
  label: string;
  source_label: string;
  source_file_name: string | null;
  source_page: number | null;
  confidence_score: number | null;
  note: string | null;
  source_record_table: string | null;
  source_record_id: string | null;
  payload: Record<string, unknown>;
  author_user_id: string | null;
  invalidated_at: string | null;
  invalidated_by: string | null;
  invalidation_reason: string | null;
  supersedes_evidence_id: string | null;
};

type DesiredEvidenceSpec = Omit<
  EvidenceRow,
  | "id"
  | "tenant_id"
  | "project_id"
  | "version_id"
  | "takeoff_job_id"
  | "estimate_item_id"
  | "invalidated_at"
  | "invalidated_by"
  | "invalidation_reason"
>;

const ACTIVE_EVIDENCE_INVALIDATION_REASON = "snapshot_replaced";
function asNullableString(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function asRequiredString(row: Record<string, unknown>, key: string) {
  const value = row[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw unprocessableEntity(
      "Données estimate_line_evidences invalides en base.",
      { row, key },
      "VALIDATION_ERROR"
    );
  }

  return value;
}

function asJsonObject(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

// Separate projections keep the proof list independent of the history
// panel and avoid constructing placeholder fields for data never selected.
export type ProofRow = Pick<EvidenceRow, "id" | "created_at" | "estimate_item_id" | "evidence_type" |
  "evidence_kind" | "label" | "source_label" | "confidence_score" | "note" | "invalidated_at">;
type SyncRow = ProofRow & Pick<EvidenceRow, "fingerprint" | "source_record_table" | "source_record_id">;

function evidenceRecord(row: unknown) {
  if (!isRecord(row)) {
    throw unprocessableEntity(
      "Données estimate_line_evidences invalides en base.",
      { row },
      "VALIDATION_ERROR"
    );
  }
  return row;
}

export function normalizeProofRow(value: unknown): ProofRow {
  const row = evidenceRecord(value);
  return {
    id: asRequiredString(row, "id"),
    created_at: asRequiredString(row, "created_at"),
    estimate_item_id: asRequiredString(row, "estimate_item_id"),
    evidence_type: asRequiredString(row, "evidence_type") as EvidenceRow["evidence_type"],
    evidence_kind: asRequiredString(row, "evidence_kind") as EvidenceRow["evidence_kind"],
    label: asRequiredString(row, "label"),
    source_label: asRequiredString(row, "source_label"),
    confidence_score: asFiniteNumber(row.confidence_score),
    note: asNullableString(row.note),
    invalidated_at: asNullableString(row.invalidated_at),
  };
}

export function normalizeSyncRow(value: unknown): SyncRow {
  const row = evidenceRecord(value);
  return {
    ...normalizeProofRow(row),
    fingerprint: asRequiredString(row, "fingerprint"),
    source_record_table: asNullableString(row.source_record_table),
    source_record_id: asNullableString(row.source_record_id),
  };
}

export function normalizeEvidenceRow(value: unknown): EvidenceRow {
  const row = evidenceRecord(value);
  return {
    ...normalizeSyncRow(row),
    tenant_id: asRequiredString(row, "tenant_id"),
    project_id: asRequiredString(row, "project_id"),
    version_id: asRequiredString(row, "version_id"),
    takeoff_job_id: asRequiredString(row, "takeoff_job_id"),
    source_file_name: asNullableString(row.source_file_name),
    source_page: asFiniteNumber(row.source_page),
    payload: asJsonObject(row.payload),
    author_user_id: asNullableString(row.author_user_id),
    invalidated_by: asNullableString(row.invalidated_by),
    invalidation_reason: asNullableString(row.invalidation_reason),
    supersedes_evidence_id: asNullableString(row.supersedes_evidence_id),
  };
}

// Keep the exact canonical spelling used by existing snapshots, including
// null for missing values. Fingerprint fields are scalars or dense ID lists.
type FingerprintValue = string | number | boolean | null | undefined | readonly string[];
function buildFingerprint(input: Record<string, FingerprintValue>) {
  const ordered: Record<string, FingerprintValue> = {};
  for (const key of Object.keys(input).sort()) ordered[key] = input[key] ?? null;
  return JSON.stringify(ordered);
}

// Used only to link replacements within a single estimate line. This key is
// never persisted. The stored fingerprint still covers the full evidence.
function replacementKey(row: Pick<EvidenceRow, "evidence_type" | "source_record_table" | "source_record_id">) {
  return JSON.stringify([row.evidence_type, row.source_record_table, row.source_record_id]);
}

function currencyFormatter() {
  const formats = new Map<string, Intl.NumberFormat>();
  return (value: number, currency: string) => {
    const code = currency.trim().length > 0 ? currency : "EUR";
    let formatter = formats.get(code);
    if (!formatter) {
      formatter = new Intl.NumberFormat("fr-FR", {
        style: "currency", currency: code, minimumFractionDigits: 2, maximumFractionDigits: 2,
      });
      formats.set(code, formatter);
    }
    return formatter.format(value / 100);
  };
}

function buildDesiredEvidences(input: {
  row: TakeoffDpgfComparisonRow;
  supplierPrice: SupplierPriceEvidenceRow | null;
  now: string;
  formatPrice: ReturnType<typeof currencyFormatter>;
}): DesiredEvidenceSpec[] {
  const desired: DesiredEvidenceSpec[] = [];

  desired.push({
    created_at: input.now,
    fingerprint: buildFingerprint({
      type: "dpgf",
      kind: "fact",
      line_id: input.row.line_id,
      label: input.row.dpgf.title,
      source_label: input.row.dpgf.source_file_name
        ? `DPGF ${input.row.dpgf.source_file_name}`
        : "DPGF importe",
      source_file_name: input.row.dpgf.source_file_name,
      source_page: input.row.dpgf.source_page,
      note: input.row.dpgf.source_page !== null ? `Ligne source ${input.row.dpgf.source_page}` : null,
      position: input.row.dpgf.position,
    }),
    evidence_type: "dpgf",
    evidence_kind: "fact",
    label: input.row.dpgf.title,
    source_label: input.row.dpgf.source_file_name
      ? `DPGF ${input.row.dpgf.source_file_name}`
      : "DPGF importe",
    source_file_name: input.row.dpgf.source_file_name,
    source_page: input.row.dpgf.source_page,
    confidence_score: null,
    note: input.row.dpgf.source_page !== null ? `Ligne source ${input.row.dpgf.source_page}` : null,
    source_record_table: "estimate_items",
    source_record_id: input.row.line_id,
    payload: {
      position: input.row.dpgf.position,
      unit: input.row.dpgf.unit,
      description: input.row.dpgf.description,
    },
    author_user_id: null,
    supersedes_evidence_id: null,
  });

  for (const item of input.row.linked_takeoff_items) {
    desired.push({
      created_at: input.now,
      fingerprint: buildFingerprint({
        type: "takeoff",
        kind: "fact",
        item_id: item.item_id,
        label: item.designation,
        source_label: item.source_file_name
          ? `${item.source_file_name}${item.source_page ? ` p.${item.source_page}` : ""}`
          : item.source_page
            ? `Plan p.${item.source_page}`
            : "Item takeoff",
        source_file_name: item.source_file_name,
        source_page: item.source_page,
        confidence_score: item.confidence,
        note: item.evidence,
      }),
      evidence_type: "takeoff",
      evidence_kind: "fact",
      label: item.designation,
      source_label: item.source_file_name
        ? `${item.source_file_name}${item.source_page ? ` p.${item.source_page}` : ""}`
        : item.source_page
          ? `Plan p.${item.source_page}`
          : "Item takeoff",
      source_file_name: item.source_file_name,
      source_page: item.source_page,
      confidence_score: item.confidence,
      note: item.evidence,
      source_record_table: "takeoff_items",
      source_record_id: item.item_id,
      payload: {
        quantity: item.quantity,
        unit: item.unit,
        metadata: item.metadata,
      },
      author_user_id: null,
      supersedes_evidence_id: null,
    });

    if (item.source_page !== null || item.source_file_name) {
      desired.push({
        created_at: input.now,
        fingerprint: buildFingerprint({
          type: "plan_zone",
          kind: "fact",
          item_id: item.item_id,
          label: item.source_page !== null ? `Zone / page ${item.source_page}` : "Zone plan",
          source_label: item.source_file_name ?? "Plan source",
          source_file_name: item.source_file_name,
          source_page: item.source_page,
          confidence_score: item.confidence,
          note: item.evidence,
        }),
        evidence_type: "plan_zone",
        evidence_kind: "fact",
        label: item.source_page !== null ? `Zone / page ${item.source_page}` : "Zone plan",
        source_label: item.source_file_name ?? "Plan source",
        source_file_name: item.source_file_name,
        source_page: item.source_page,
        confidence_score: item.confidence,
        note: item.evidence,
        source_record_table: "takeoff_items",
        source_record_id: item.item_id,
        payload: {
          item_id: item.item_id,
          quantity: item.quantity,
          unit: item.unit,
        },
        author_user_id: null,
        supersedes_evidence_id: null,
      });
    }
  }

  if (input.row.linked_takeoff_items.length > 1 && input.row.takeoff_quantity !== null) {
    desired.push({
      created_at: input.now,
      fingerprint: buildFingerprint({
        type: "formula",
        kind: "inference",
        line_id: input.row.line_id,
        linked_takeoff_item_ids: input.row.linked_takeoff_items.map((item) => item.item_id).sort(),
        takeoff_quantity: input.row.takeoff_quantity,
        quantity_unit: input.row.quantity_unit,
      }),
      evidence_type: "formula",
      evidence_kind: "inference",
      label: `Somme de ${input.row.linked_takeoff_items.length} items takeoff`,
      source_label: "Aggregation manuelle",
      source_file_name: null,
      source_page: null,
      confidence_score: input.row.confidence_score,
      note: "La quantité takeoff agregee provient de plusieurs items relies.",
      source_record_table: null,
      source_record_id: null,
      payload: {
        linked_takeoff_item_ids: input.row.linked_takeoff_items.map((item) => item.item_id),
        takeoff_quantity: input.row.takeoff_quantity,
        quantity_unit: input.row.quantity_unit,
      },
      author_user_id: null,
      supersedes_evidence_id: null,
    });
  }

  if (input.supplierPrice) {
    const price = input.formatPrice(input.supplierPrice.unit_price_cents, input.supplierPrice.currency);
    desired.push({
      created_at: input.now,
      fingerprint: buildFingerprint({
        type: "price_source",
        kind: "fact",
        supplier_price_id: input.supplierPrice.id,
        label: input.supplierPrice.supplier_sku ?? "Prix fournisseur selectionne",
        price_note: price,
      }),
      evidence_type: "price_source",
      evidence_kind: "fact",
      label: input.supplierPrice.supplier_sku ?? "Prix fournisseur selectionne",
      source_label: "Pricebook fournisseur",
      source_file_name: null,
      source_page: null,
      confidence_score: null,
      note: [
        `${price} / ${input.supplierPrice.unit}`,
        input.supplierPrice.notes ?? null,
      ]
        .filter((part): part is string => Boolean(part))
        .join(" - "),
      source_record_table: "supplier_pricebook",
      source_record_id: input.supplierPrice.id,
      payload: {
        valid_from: input.supplierPrice.valid_from,
        valid_to: input.supplierPrice.valid_to,
        unit: input.supplierPrice.unit,
        currency: input.supplierPrice.currency,
      },
      author_user_id: null,
      supersedes_evidence_id: null,
    });
  }

  if (input.row.applied_decision?.reason?.trim()) {
    desired.push({
      created_at: input.row.applied_decision.decided_at,
      fingerprint: buildFingerprint({
        type: "comment",
        kind:
          input.row.applied_decision.decision === "manual_fix" ||
          input.row.applied_decision.decision === "out_of_scope"
            ? "hypothesis"
            : "inference",
        decision_id: input.row.applied_decision.id,
        decision: input.row.applied_decision.decision,
        reason: input.row.applied_decision.reason,
        source: input.row.applied_decision.source,
      }),
      evidence_type: "comment",
      evidence_kind:
        input.row.applied_decision.decision === "manual_fix" ||
        input.row.applied_decision.decision === "out_of_scope"
          ? "hypothesis"
          : "inference",
      label:
        input.row.applied_decision.decision === "manual_fix"
          ? "Hypothèse manuelle"
          : "Arbitrage de revue",
      source_label:
        input.row.applied_decision.source === "carried_over"
          ? "Décision reprise depuis une version précédente"
          : "Décision de revue humaine",
      source_file_name: null,
      source_page: null,
      confidence_score: null,
      note: input.row.applied_decision.reason,
      source_record_table: "takeoff_dpgf_review_decisions",
      source_record_id: input.row.applied_decision.id,
      payload: {
        decision: input.row.applied_decision.decision,
        source: input.row.applied_decision.source,
        carried_over_from_version_id: input.row.applied_decision.carried_over_from_version_id,
        carried_over_from_version_number:
          input.row.applied_decision.carried_over_from_version_number,
      },
      author_user_id: input.row.applied_decision.decided_by,
      supersedes_evidence_id: null,
    });
  }

  return desired;
}

function mapReplacementStatus(input: {
  row: EvidenceRow;
  replacedByEvidenceId: string | null;
}): TakeoffLineEvidenceStatus {
  if (input.row.invalidated_at && input.replacedByEvidenceId) {
    return "replaced";
  }

  if (input.row.invalidated_at) {
    return "invalidated";
  }

  return "active";
}

function toLineEvidenceEntry(input: {
  row: EvidenceRow;
  authorNameById: Map<string, string>;
  replacedByEvidenceId: string | null;
}): TakeoffLineEvidence {
  return {
    evidence_id: input.row.id,
    type: input.row.evidence_type,
    kind: input.row.evidence_kind,
    label: input.row.label,
    source: input.row.source_label,
    source_file_name: input.row.source_file_name,
    source_page: input.row.source_page,
    confidence_score: input.row.confidence_score,
    note: input.row.note,
    created_at: input.row.created_at,
    author_name:
      input.row.author_user_id !== null
        ? (input.authorNameById.get(input.row.author_user_id) ?? null)
        : null,
    status: mapReplacementStatus({
      row: input.row,
      replacedByEvidenceId: input.replacedByEvidenceId,
    }),
    supersedes_evidence_id: input.row.supersedes_evidence_id,
    replaced_by_evidence_id: input.replacedByEvidenceId,
  };
}

export type EvidenceInsert = Omit<
  EvidenceRow,
  "id" | "invalidated_at" | "invalidated_by" | "invalidation_reason"
>;

export type TakeoffLineEvidenceSyncInput = {
  tenantId: string;
  userId: string | null;
  projectId: string;
  versionId: string;
  jobId: string;
  rows: TakeoffDpgfComparisonRow[];
  supplierPriceByEstimateItemId?: Map<string, SupplierPriceEvidenceRow>;
};

export type TakeoffLineEvidenceSyncPlan = {
  invalidateIds: string[];
  invalidation: {
    invalidated_at: string;
    invalidated_by: string | null;
    invalidation_reason: string;
  };
  inserts: EvidenceInsert[];
};

export function prepareTakeoffLineEvidenceSync(
  input: TakeoffLineEvidenceSyncInput & {
    existingRows: SyncRow[];
    now: string;
  }
): TakeoffLineEvidenceSyncPlan {
  const existingByLineId = new Map<string, SyncRow[]>();
  for (const row of input.existingRows) {
    const rows = existingByLineId.get(row.estimate_item_id) ?? [];
    rows.push(row);
    existingByLineId.set(row.estimate_item_id, rows);
  }

  const formatPrice = currencyFormatter();
  const invalidateIds: string[] = [];
  const inserts: EvidenceInsert[] = [];

  for (const row of input.rows) {
    const desired = buildDesiredEvidences({
      row,
      now: input.now,
      formatPrice,
      supplierPrice: input.supplierPriceByEstimateItemId?.get(row.line_id) ?? null,
    });
    const existingForLine = existingByLineId.get(row.line_id) ?? [];
    const existingByFingerprint = new Map(
      existingForLine.map((entry) => [entry.fingerprint, entry] as const)
    );
    const desiredFingerprints = new Set(desired.map((entry) => entry.fingerprint));
    const removedByReplacementKey = new Map<string, SyncRow>();

    for (const existing of existingForLine) {
      if (desiredFingerprints.has(existing.fingerprint)) {
        continue;
      }

      invalidateIds.push(existing.id);
      removedByReplacementKey.set(replacementKey(existing), existing);
    }

    for (const desiredEntry of desired) {
      if (existingByFingerprint.has(desiredEntry.fingerprint)) {
        continue;
      }

      const superseded = removedByReplacementKey.size ? removedByReplacementKey.get(replacementKey(desiredEntry)) : null;
      inserts.push({
        created_at: desiredEntry.created_at,
        tenant_id: input.tenantId,
        project_id: input.projectId,
        version_id: input.versionId,
        takeoff_job_id: input.jobId,
        estimate_item_id: row.line_id,
        fingerprint: desiredEntry.fingerprint,
        evidence_type: desiredEntry.evidence_type,
        evidence_kind: desiredEntry.evidence_kind,
        label: desiredEntry.label,
        source_label: desiredEntry.source_label,
        source_file_name: desiredEntry.source_file_name,
        source_page: desiredEntry.source_page,
        confidence_score: desiredEntry.confidence_score,
        note: desiredEntry.note,
        source_record_table: desiredEntry.source_record_table,
        source_record_id: desiredEntry.source_record_id,
        payload: desiredEntry.payload,
        author_user_id: desiredEntry.author_user_id,
        supersedes_evidence_id: superseded?.id ?? null,
      });
    }
  }

  return {
    invalidateIds,
    invalidation: {
      invalidated_at: input.now,
      invalidated_by: input.userId,
      invalidation_reason: ACTIVE_EVIDENCE_INVALIDATION_REASON,
    },
    inserts,
  };
}

export function buildTakeoffLineEvidencePanel(input: {
  rows: EvidenceRow[];
  authorNameById: Map<string, string>;
  versionId: string;
  jobId: string;
  lineId: string;
}): TakeoffLineEvidencePanelResponse {
  const replacedByEvidenceIdBySourceId = new Map<string, string>();
  for (const row of input.rows) {
    if (row.supersedes_evidence_id) {
      replacedByEvidenceIdBySourceId.set(row.supersedes_evidence_id, row.id);
    }
  }

  const entries = input.rows.map((row) =>
    toLineEvidenceEntry({
      row,
      authorNameById: input.authorNameById,
      replacedByEvidenceId: replacedByEvidenceIdBySourceId.get(row.id) ?? null,
    })
  );

  return {
    line_id: input.lineId,
    version_id: input.versionId,
    job_id: input.jobId,
    evidences: entries.filter((entry) => entry.status === "active"),
    history: entries.filter((entry) => entry.status !== "active"),
  };
}

export function mapActiveLineEvidenceRowsToProofs(
  rows: ProofRow[]
): TakeoffDpgfComparisonProof[] {
  return rows
    .filter((row) => row.invalidated_at === null)
    .map((row) => ({
      proof_id: row.id,
      type: row.evidence_type,
      kind: row.evidence_kind,
      label: row.label,
      source: row.source_label,
      confidence_score: row.confidence_score,
      note: row.note,
    }));
}
