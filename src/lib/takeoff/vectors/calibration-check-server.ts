import "server-only";

import { createHash } from "node:crypto";

import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import { parsePreparationSnapshot } from "@/lib/takeoff/preparation-source-loader";
import { planCalibrationReview } from "@/lib/takeoff/rules/recompute-server";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { assertTakeoffOperatorActionRole, parseWithSchema } from "@/lib/takeoff/server-helpers";
import {
  activeCalibrationChecks, CALIBRATION_CHECK_HISTORY_LIMIT, CALIBRATION_CHECK_LIMIT, calibrationCheckOf,
  saveCalibrationCheckInputSchema, saveCalibrationCheckResultSchema, type CalibrationCheck,
} from "@/lib/takeoff/vectors/calibration-check";
import { VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";

export async function saveTakeoffCalibrationCheck(jobId: string, pageId: string, body: unknown) {
  jobId = parseWithSchema(takeoffJobIdSchema, jobId, "Identifiant du métré invalide.").toLowerCase();
  pageId = parseWithSchema(takeoffJobIdSchema, pageId, "Identifiant de la feuille invalide.").toLowerCase();
  const context = await getAuthenticatedTakeoffContext();
  const { supabase, tenantId, tenantRole, userId } = context;
  assertTakeoffOperatorActionRole(tenantRole);
  const { source_sha256, ...requested } = parseWithSchema(saveCalibrationCheckInputSchema, body, "Cote de contrôle invalide.");
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase, tenantId, jobId });
  const conflict = (message: string) => new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, jobId, message, retryable: false });
  if (job.status !== "completed") throw conflict("Ce métré doit être terminé et encore ouvert à la revue.");

  const [pageRead, sourceRead] = await Promise.all([
    supabase.from("takeoff_vector_pages").select("plan_file_id, source_page, reading")
      .eq("tenant_id", tenantId).eq("job_id", jobId).eq("id", pageId).maybeSingle(),
    supabase.from("takeoff_jobs").select("preparation_snapshot").eq("tenant_id", tenantId).eq("id", jobId).single(),
  ]);
  if (pageRead.error || sourceRead.error) throw mapSupabaseError(pageRead.error ?? sourceRead.error!, "Impossible de relire la feuille.");
  const row = pageRead.data;
  if (!row) throw new TakeoffError({ status: 404, code: TakeoffErrorCode.NOT_FOUND, jobId,
    message: "Feuille introuvable dans ce métré.", retryable: false });
  const reading = VectorPageRecordSchema.parse(row.reading);
  const calibration = reading.scale.calibration;
  if (!calibration) throw conflict("Cette feuille ne possède pas de calibration à contrôler.");

  // The viewer hashes the bytes PDF.js actually displayed. Compare them to the calibrated revision sealed by this job.
  const snapshot = parsePreparationSnapshot(sourceRead.data.preparation_snapshot);
  const original = snapshot?.preparation.conventions.calibration;
  const source = snapshot?.preparation.sources.find(entry => entry.document_id === original?.document_id && entry.kind === "plan" && entry.active && entry.confirmed);
  if (original?.page !== row.source_page || !source || source.content_hash !== source_sha256 ||
      (row.plan_file_id !== null ? source.document_id !== row.plan_file_id : source.document_id !== `upload:${source_sha256}`)) {
    throw conflict("La feuille affichée doit correspondre à la révision utilisée pour la calibration.");
  }

  const input = { ...requested, calibration_line: calibration.reference_line ?? requested.calibration_line };
  const id = createHash("sha256").update(JSON.stringify([pageId, input])).digest("hex");
  const checks = calibration.checks ?? [];
  const previous = checks.find(check => check.id === id);
  if (previous) return { check: previous, reopened: 0 };
  const result = calibrationCheckOf(input, { size: reading.size_pt, denominator: reading.scale.denominator ?? calibration.denominator,
    referenceLine: calibration.reference_line, referenceSpan: calibration.reference_span_pt,
    zoneRequired: calibration.multiple_scales !== false, zones: reading.scale.zones });
  if ("error" in result) throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, jobId,
    message: result.error, retryable: false });

  const active = activeCalibrationChecks(checks);
  const replaced = active.find(check => check.id === input.replaces_check_id);
  if (input.replaces_check_id && !replaced) throw conflict("Ce contrôle a changé. Rechargez la feuille avant de le remplacer.");
  if (checks.length >= CALIBRATION_CHECK_HISTORY_LIMIT || (!replaced && active.length >= CALIBRATION_CHECK_LIMIT)) {
    throw conflict("Le nombre maximal de contrôles ou de corrections de cette feuille est atteint.");
  }
  const draft: CalibrationCheck = { id, ...input, comparison: result.comparison };
  const writer = createServiceRoleClient();
  const review = draft.comparison.consistent && !replaced ? { stamp: null, writes: [], unlocatedSurfaces: 0 } : await planCalibrationReview({
    supabase: writer, jobId, tenantId, projectId: job.project_id, versionId: job.estimate_version_id, pageId, check: draft, replaced,
    scale: { ...reading.scale, calibration: { ...calibration, checks: [...checks, draft] } },
  });
  const check = { ...draft, ...(review.unlocatedSurfaces > 0 ? { unlocated_surfaces: review.unlocatedSurfaces } : {}) };
  const saved = await writer.rpc("save_takeoff_calibration_check", {
    p_tenant_id: tenantId, p_job_id: jobId, p_project_id: job.project_id, p_version_id: job.estimate_version_id, p_page_id: pageId,
    p_actor_id: userId, p_expected_scale: reading.scale, p_check: check, p_stamp: review.stamp, p_items: review.writes,
  });
  if (saved.error?.code === "40001" || (!saved.error && saved.data === null)) {
    throw conflict("La lecture ou la revue a changé. Rechargez la feuille avant d’enregistrer le contrôle.");
  }
  if (saved.error) throw mapSupabaseError(saved.error, "Impossible d’enregistrer le contrôle d’échelle.");
  return saveCalibrationCheckResultSchema.parse({ check, reopened: saved.data });
}
