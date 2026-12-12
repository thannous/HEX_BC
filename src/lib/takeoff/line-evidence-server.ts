import "server-only";

import { z } from "zod";
import { type AuthenticatedTakeoffContext, getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { parseWithSchema } from "@/lib/takeoff/server-helpers";
import { takeoffJobIdSchema, type TakeoffLineEvidencePanelQuery } from "@/lib/takeoff/schemas";
import type { TakeoffDpgfComparisonResponse, TakeoffLineEvidencePanelResponse } from "@/lib/takeoff/types";
import type { SupplierPriceEvidenceRow } from "@/lib/takeoff/evidence-preparation";
import { type TakeoffDpgfEstimateItem } from "@/lib/takeoff/dpgf-comparison-preparation";
import { loadTakeoffDpgfComparisonContext } from "@/lib/takeoff/dpgf-comparison-context-server";
import type { TakeoffDpgfComparisonContext } from "@/lib/takeoff/dpgf-comparison-context-server";
import { computeTakeoffDpgfRows } from "@/lib/takeoff/dpgf-compare";
import {
  listSupplierPriceEvidenceRows,
  listTakeoffLineEvidenceRows,
  mapActiveLineEvidenceRowsToProofs,
  mapTakeoffLineEvidencePanel,
  syncTakeoffLineEvidences,
} from "@/lib/takeoff/evidence";

export async function buildSupplierPriceEvidenceByEstimateItemId(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  estimateItems: TakeoffDpgfEstimateItem[];
}) {
  const selectedPriceIds = input.estimateItems
    .map((item) => item.selected_supplier_price_id ?? null)
    .filter((priceId): priceId is string => typeof priceId === "string");

  if (selectedPriceIds.length === 0) {
    return new Map<string, SupplierPriceEvidenceRow>();
  }

  const supplierPriceById = await listSupplierPriceEvidenceRows({
    supabase: input.supabase as never,
    tenantId: input.tenantId,
    supplierPriceIds: selectedPriceIds,
  });

  return new Map(
    input.estimateItems.flatMap((item) => {
      if (!item.selected_supplier_price_id) {
        return [];
      }

      const supplierPrice = supplierPriceById.get(item.selected_supplier_price_id);
      if (!supplierPrice) {
        return [];
      }

      return [[item.id, supplierPrice] as const];
    })
  );
}

/** Preserve human notes as evidence, separately from whether their quantity acceptance is still current. */
export function rowsWithDecisionNotes(context: TakeoffDpgfComparisonContext, rows: TakeoffDpgfComparisonResponse["rows"]) {
  const current = new Map((context.comparisonInput.reviewDecisions ?? []).map(decision => [decision.estimate_item_id, decision]));
  return rows.map(row => {
    if (row.applied_decision) return row;
    const note = current.get(row.line_id) ?? context.comparisonInput.carriedReviewDecisions?.get(row.line_id);
    return note?.reason?.trim() && note.line_label === row.line_label && note.source_file_name === row.dpgf.source_file_name
      && note.source_page === row.dpgf.source_page ? { ...row, applied_decision: note } : row;
  });
}

export async function syncAndHydrateTakeoffLineProofs(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  userId: string | null;
  projectId: string;
  versionId: string;
  jobId: string;
  rows: TakeoffDpgfComparisonResponse["rows"];
  evidenceRows?: TakeoffDpgfComparisonResponse["rows"];
  supplierPriceByEstimateItemId: Map<string, SupplierPriceEvidenceRow>;
}) {
  if (input.rows.length === 0) {
    return input.rows;
  }

  const source = input.evidenceRows ?? input.rows;
  const unchanged = await syncTakeoffLineEvidences({
    supabase: input.supabase as never,
    tenantId: input.tenantId,
    userId: input.userId,
    projectId: input.projectId,
    versionId: input.versionId,
    jobId: input.jobId,
    rows: source,
    supplierPriceByEstimateItemId: input.supplierPriceByEstimateItemId,
  });

  const sameLines = source.length === input.rows.length && source.every((row, i) => row.line_id === input.rows[i].line_id);
  const evidenceRows = (sameLines && unchanged) || await listTakeoffLineEvidenceRows({
    supabase: input.supabase as never,
    tenantId: input.tenantId,
    versionId: input.versionId,
    jobId: input.jobId,
    lineIds: input.rows.map((row) => row.line_id),
    includeHistory: false,
  });

  const proofsByLineId = new Map<string, ReturnType<typeof mapActiveLineEvidenceRowsToProofs>>();
  for (const evidenceRow of evidenceRows) {
    const current = proofsByLineId.get(evidenceRow.estimate_item_id) ?? [];
    current.push(...mapActiveLineEvidenceRowsToProofs([evidenceRow]));
    proofsByLineId.set(evidenceRow.estimate_item_id, current);
  }

  return input.rows.map((row) => ({
    ...row,
    proofs: proofsByLineId.get(row.line_id) ?? row.proofs,
  }));
}

export async function refreshTakeoffLineEvidenceSnapshot(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  userId: string | null;
  versionId: string;
  jobId: string;
  estimateItemIds: string[];
}) {
  if (input.estimateItemIds.length === 0) return;

  const context = await loadTakeoffDpgfComparisonContext({
    auth: input,
    versionId: input.versionId,
    jobId: input.jobId,
    estimateItemIds: input.estimateItemIds,
  });
  const selected = new Set(input.estimateItemIds);
  const rows = computeTakeoffDpgfRows(context.comparisonInput).rows.filter(row => selected.has(row.line_id));
  const supplierPriceByEstimateItemId = await buildSupplierPriceEvidenceByEstimateItemId({
    supabase: context.supabase,
    tenantId: context.tenantId,
    estimateItems: context.estimateItems,
  });
  await syncTakeoffLineEvidences({
    supabase: context.supabase as never,
    tenantId: context.tenantId,
    userId: context.userId,
    projectId: context.projectId,
    versionId: context.comparisonInput.versionId,
    jobId: context.comparisonInput.jobId,
    rows: rowsWithDecisionNotes(context, rows),
    supplierPriceByEstimateItemId,
  });
}

export async function fetchTakeoffLineEvidencePanel(
  jobId: string,
  input: TakeoffLineEvidencePanelQuery & {
    line_id: string;
  }
): Promise<TakeoffLineEvidencePanelResponse> {
  const { supabase, tenantId, userId } = await getAuthenticatedTakeoffContext();
  const normalizedJobId = parseWithSchema(
    takeoffJobIdSchema,
    jobId,
    "Identifiant job invalide."
  );
  const normalizedVersionId = parseWithSchema(
    z.string().uuid("version_id invalide."),
    input.version_id,
    "version_id invalide."
  );
  const normalizedLineId = parseWithSchema(
    z.string().uuid("line_id invalide."),
    input.line_id,
    "line_id invalide."
  );

  await refreshTakeoffLineEvidenceSnapshot({
    supabase,
    tenantId,
    userId,
    versionId: normalizedVersionId,
    jobId: normalizedJobId,
    estimateItemIds: [normalizedLineId],
  });

  return mapTakeoffLineEvidencePanel({
    supabase: supabase as never,
    tenantId,
    versionId: normalizedVersionId,
    jobId: normalizedJobId,
    lineId: normalizedLineId,
  });
}
