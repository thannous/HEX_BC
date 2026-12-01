import "server-only";

import {
  getAuthenticatedTakeoffContext,
  getTakeoffJobDetailByIdOrThrow,
  listAllTakeoffItemsByJobId,
  type AuthenticatedTakeoffContext,
} from "@/lib/takeoff/job-read-server";
import { listActiveTakeoffMappingRules } from "@/lib/takeoff/mapping-rules-server";
import { computeTakeoffMappingPreview } from "@/lib/takeoff/mapping-engine";
import { parseWithSchema } from "@/lib/takeoff/server-helpers";
import { parseApplyTakeoffPayload } from "@/lib/takeoff/query-parsers";
import { takeoffJobIdSchema, takeoffPreviewConversionResponseSchema } from "@/lib/takeoff/schemas";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { TakeoffApplyRequest, TakeoffPreviewConversionResponse } from "@/lib/takeoff/types";

export async function buildTakeoffMappingPreviewForJob(input: {
  supabase: AuthenticatedTakeoffContext["supabase"];
  tenantId: string;
  jobId: string;
  request: TakeoffApplyRequest;
  forApply?: boolean;
}): Promise<TakeoffPreviewConversionResponse> {
  const [items, rules] = await Promise.all([
    listAllTakeoffItemsByJobId({
      supabase: input.supabase,
      tenantId: input.tenantId,
      jobId: input.jobId,
      forApply: input.forApply,
    }),
    listActiveTakeoffMappingRules({
      supabase: input.supabase,
      tenantId: input.tenantId,
    }),
  ]);

  const preview = computeTakeoffMappingPreview({
    items,
    rules,
    overrides: input.request.overrides,
  });

  return parseWithSchema(
    takeoffPreviewConversionResponseSchema,
    {
      job_id: input.jobId,
      strategy: input.request.strategy,
      target_section_id: input.request.target_section_id ?? null,
      summary: preview.summary,
      items: preview.items,
    },
    "Aperçu d’impact invalide."
  );
}

export async function previewTakeoffJobConversion(
  jobId: string,
  body: unknown
): Promise<TakeoffPreviewConversionResponse> {
  const { supabase, tenantId } = await getAuthenticatedTakeoffContext();
  const normalizedJobId = parseWithSchema(
    takeoffJobIdSchema,
    jobId,
    "Identifiant job invalide."
  );
  const request = parseApplyTakeoffPayload(body);
  const jobRow = await getTakeoffJobDetailByIdOrThrow({
    supabase,
    tenantId,
    jobId: normalizedJobId,
  });

  if (jobRow.estimate_version_id === null) {
    throw new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT,
      message: "Aucun devis n’est rattaché à ce métré.", retryable: false, jobId: normalizedJobId });
  }

  if (jobRow.status !== "completed") {
    throw new TakeoffError({
      status: 409,
      code: TakeoffErrorCode.CONFLICT,
      message: "Le métré doit être terminé pour calculer l’aperçu d’impact.",
      details: {
        current_status: jobRow.status,
        allowed_statuses: ["completed"],
      },
      retryable: false,
      jobId: normalizedJobId,
    });
  }

  return buildTakeoffMappingPreviewForJob({
    supabase,
    tenantId,
    jobId: normalizedJobId,
    request,
  });
}
