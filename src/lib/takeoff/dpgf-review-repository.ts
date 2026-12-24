import "server-only";

import { z } from "zod";

import { mapSupabaseError } from "@/lib/http/api-response";
import { TakeoffErrorCode, toTakeoffError } from "@/lib/takeoff/errors";
import type { AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { parseWithSchema } from "@/lib/takeoff/server-helpers";
import {
  TAKEOFF_DPGF_LINKS_SELECT,
  TAKEOFF_DPGF_REVIEW_DECISIONS_SELECT,
  getEstimateVersionNumbersById,
} from "@/lib/takeoff/dpgf-comparison-repository";
import { buildTakeoffDpgfReviewDecisionRecord } from "@/lib/takeoff/dpgf-comparison-preparation";
import {
  requireTakeoffDpgfReviewTarget,
  type buildTakeoffDpgfManualLinkPlan,
  type buildTakeoffDpgfReviewDecisionPlan,
  type TakeoffDpgfExistingDecision,
  type TakeoffDpgfManualLinkItem,
  type TakeoffDpgfReviewDecisionTarget,
  type TakeoffDpgfReviewTarget,
  type TakeoffDpgfSourceDecision,
} from "@/lib/takeoff/dpgf-review-preparation";

type ReviewScope = {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  versionId: string;
  jobId: string;
  estimateItemId: string;
};

function throwReviewReadError(
  error: Parameters<typeof mapSupabaseError>[0] | null,
  message: string,
  jobId: string
) {
  if (error) {
    throw toTakeoffError(mapSupabaseError(error, message), {
      fallbackCode: TakeoffErrorCode.INTERNAL_ERROR,
      retryable: false,
      jobId,
    });
  }
}

export async function loadTakeoffDpgfManualLinkTargets(
  input: ReviewScope & { takeoffItemIds: string[] }
) {
  const [estimateItemRow, takeoffItemRows] = await Promise.all([
    input.supabase
      .from("estimate_items")
      .select("id, tenant_id, version_id, item_type, source_provider, source_file_name")
      .eq("tenant_id", input.tenantId)
      .eq("id", input.estimateItemId)
      .maybeSingle(),
    input.takeoffItemIds.length > 0
      ? input.supabase
          .from("takeoff_items")
          .select("id, tenant_id, job_id")
          .eq("tenant_id", input.tenantId)
          .eq("is_excluded", false)
          .in("id", input.takeoffItemIds)
      : Promise.resolve({ data: [], error: null }),
  ]);

  // Keep the line/version/eligibility failure ahead of the parallel items failure.
  throwReviewReadError(estimateItemRow.error, "Impossible de charger la ligne DPGF.", input.jobId);
  requireTakeoffDpgfReviewTarget({
    ...input,
    estimateItem: estimateItemRow.data as TakeoffDpgfReviewTarget | null,
  });
  throwReviewReadError(takeoffItemRows.error, "Impossible de charger les items takeoff.", input.jobId);
  return ((takeoffItemRows.data ?? []) as TakeoffDpgfManualLinkItem[]).filter(Boolean);
}

export async function saveTakeoffDpgfManualLinkPlan(input: ReviewScope & {
  plan: ReturnType<typeof buildTakeoffDpgfManualLinkPlan>;
}): Promise<unknown[]> {
  const { data: savedLinkIds, error: saveError } = await input.supabase.rpc(
    "save_takeoff_dpgf_manual_links",
    input.plan.rpcArgs
  );
  throwReviewReadError(saveError, input.plan.mutationErrorMessage, input.jobId);
  parseWithSchema(
    z.array(z.string().uuid()),
    savedLinkIds ?? [],
    "La réponse save_takeoff_dpgf_manual_links est invalide."
  );

  const { data, error } = await input.supabase
    .from("takeoff_dpgf_links")
    .select(TAKEOFF_DPGF_LINKS_SELECT)
    .eq("tenant_id", input.tenantId)
    .eq("version_id", input.versionId)
    .eq("takeoff_job_id", input.jobId)
    .eq("estimate_item_id", input.estimateItemId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  throwReviewReadError(error, "Impossible de recharger les liens manuels DPGF.", input.jobId);
  // Normalize after evidence refresh, as in the public mutation's original order.
  return (data ?? []) as unknown[];
}

export async function loadTakeoffDpgfReviewDecisionTarget(input: ReviewScope) {
  const [estimateItemRow, existingDecisionRow] = await Promise.all([
    input.supabase
      .from("estimate_items")
      .select(
        "id, tenant_id, version_id, item_type, source_provider, source_file_name, source_page, position, title, description, quantity"
      )
      .eq("tenant_id", input.tenantId)
      .eq("id", input.estimateItemId)
      .maybeSingle(),
    input.supabase
      .from("takeoff_dpgf_review_decisions")
      .select(TAKEOFF_DPGF_REVIEW_DECISIONS_SELECT)
      .eq("tenant_id", input.tenantId)
      .eq("version_id", input.versionId)
      .eq("takeoff_job_id", input.jobId)
      .eq("estimate_item_id", input.estimateItemId)
      .maybeSingle(),
  ]);

  throwReviewReadError(estimateItemRow.error, "Impossible de charger la ligne DPGF.", input.jobId);
  const estimateItem = requireTakeoffDpgfReviewTarget({
    ...input,
    estimateItem: estimateItemRow.data as TakeoffDpgfReviewDecisionTarget | null,
  });
  throwReviewReadError(
    existingDecisionRow.error,
    "Impossible de charger la décision DPGF existante.",
    input.jobId
  );
  return {
    estimateItem,
    existingDecision: (existingDecisionRow.data ?? null) as TakeoffDpgfExistingDecision | null,
  };
}

export async function loadTakeoffDpgfSourceDecision(input: {
  supabase: ReviewScope["supabase"];
  tenantId: string;
  jobId: string;
  sourceVersionId: string;
  sourceEstimateItemId: string;
  reviewReference: string;
}): Promise<TakeoffDpgfSourceDecision | null> {
  const { data, error } = await input.supabase
    .from("takeoff_dpgf_review_decisions")
    .select("carried_over_from_version_id, carried_over_at, updated_at")
    .eq("tenant_id", input.tenantId)
    .eq("version_id", input.sourceVersionId)
    .eq("takeoff_job_id", input.jobId)
    .eq("review_reference", input.reviewReference)
    .eq("estimate_item_id", input.sourceEstimateItemId)
    .order("updated_at", { ascending: false })
    .maybeSingle();
  throwReviewReadError(error, "Impossible de charger la décision DPGF source.", input.jobId);
  return (data ?? null) as TakeoffDpgfSourceDecision | null;
}

export async function saveTakeoffDpgfReviewDecisionPlan(input: {
  supabase: ReviewScope["supabase"];
  tenantId: string;
  jobId: string;
  plan: ReturnType<typeof buildTakeoffDpgfReviewDecisionPlan>;
}) {
  const { data, error } = await input.supabase
    .from("takeoff_dpgf_review_decisions")
    .upsert(input.plan.upsertPayload, {
      onConflict: "tenant_id,version_id,takeoff_job_id,estimate_item_id",
    })
    .select(TAKEOFF_DPGF_REVIEW_DECISIONS_SELECT)
    .single();
  throwReviewReadError(error, "Impossible d'enregistrer la décision DPGF.", input.jobId);

  const savedRow = data as unknown;
  const carriedOverVersionId =
    typeof savedRow === "object" && savedRow !== null && !Array.isArray(savedRow) &&
    "carried_over_from_version_id" in savedRow &&
    typeof savedRow.carried_over_from_version_id === "string"
      ? savedRow.carried_over_from_version_id
      : null;
  const carriedOverVersionNumberById = await getEstimateVersionNumbersById({
    supabase: input.supabase,
    tenantId: input.tenantId,
    versionIds: carriedOverVersionId ? [carriedOverVersionId] : [],
  });
  return buildTakeoffDpgfReviewDecisionRecord({
    row: savedRow,
    carriedOverVersionNumberById,
  });
}
