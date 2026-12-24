import "server-only";

import { createHash } from "node:crypto";

import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import {
  getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow, type AuthenticatedTakeoffContext,
} from "@/lib/takeoff/job-read-server";
import { recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { assertTakeoffOperatorActionRole, parseWithSchema } from "@/lib/takeoff/server-helpers";
import {
  SURFACE_DEDUCTION_LIMITS,
  savedSurfaceDeductionReport,
  surfaceDeductionCommandSchema,
  surfaceDeductionRecordSchema,
  surfaceDeductionTargetSchema,
  surfaceOutlineSchema,
  type SurfacePoint,
  type SurfaceZone,
} from "@/lib/takeoff/surface-deduction-contracts";
import { surfaceDeductionScaleUsable } from "@/lib/takeoff/surface-deduction-scale";
import { readSurfaceDeductionSources, surfaceDeductionSource } from "@/lib/takeoff/surface-deduction-source-server";
import { getVectorReviewPermissions } from "@/lib/takeoff/vector-review-permissions-server";
import { extractVectorPage, VectorExtractionError } from "@/lib/takeoff/vectors/extraction";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { StoredVectorItemGeometrySchema, VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";
import { checkAttestedTakeoffPlan, readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import {
  isSimpleSurfaceOutline,
  measureSurfaceDeductions,
  proposeSurfaceDeduction,
  surfacePolygon,
} from "@/lib/takeoff/vectors/surface-deductions";
import type { Json } from "@/types/database";

type SurfaceDeductionTarget = { item_id: string; page_id: string };

/**
 * The measured surface of a retained sheet a deduction is about, read and checked for the member (job, rights, sheet,
 * scale, plan revision) before any proposal or change. `withStamp` reads the dossier fingerprint a change writes against.
 */
async function loadSurfaceDeductionTarget(context: AuthenticatedTakeoffContext, jobId: string, target: SurfaceDeductionTarget,
  withStamp: boolean, expectedProjectId?: string) {
  const { supabase, tenantId } = context;
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase, tenantId, jobId });
  const conflict = (message: string) => new TakeoffError({
    status: 409, code: TakeoffErrorCode.CONFLICT, jobId, message, retryable: false,
  });
  if (expectedProjectId && job.project_id !== expectedProjectId) {
    throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, jobId, message: "Accès refusé.", retryable: false });
  }
  if (job.status !== "completed" || job.level !== "C" || !job.plan_set_id) {
    throw conflict("Ce métré ne permet plus de modifier des zones à déduire.");
  }

  if (!(await getVectorReviewPermissions(context, job)).canEditSurface) {
    throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, jobId, message: "Accès refusé.", retryable: false });
  }
  const service = createServiceRoleClient();
  // Read the same dossier fingerprint as the revision rules before reading their inputs.
  // The write checks the fingerprint again in its transaction.
  const [stamp, sourceRows, geometryRow, pageRow, itemRow] = await Promise.all([
    withStamp ? service.rpc("read_takeoff_surface_dossier_stamp", {
      p_tenant_id: tenantId, p_project_id: job.project_id,
    }) : null,
    readSurfaceDeductionSources(context, job),
    supabase.from("takeoff_item_geometries").select("geometry,surface_deductions")
      .eq("tenant_id", tenantId).eq("job_id", jobId).eq("takeoff_item_id", target.item_id).eq("vector_page_id", target.page_id).maybeSingle(),
    supabase.from("takeoff_vector_pages").select("plan_file_id,source_page,reading")
      .eq("tenant_id", tenantId).eq("job_id", jobId).eq("id", target.page_id).maybeSingle(),
    supabase.from("takeoff_items").select("unit,source_page")
      .eq("tenant_id", tenantId).eq("job_id", jobId).eq("id", target.item_id).maybeSingle(),
  ]);
  const readError = stamp?.error ?? geometryRow.error ?? pageRow.error ?? itemRow.error;
  if (readError) throw mapSupabaseError(readError, "Impossible de relire la surface et son plan.");
  const page = pageRow.data;
  const item = itemRow.data;
  const geometry = StoredVectorItemGeometrySchema.safeParse(geometryRow.data?.geometry);
  const pageReading = VectorPageRecordSchema.safeParse(page?.reading);
  const source = page && surfaceDeductionSource(sourceRows, page);
  const denominator = pageReading.data?.scale.denominator;
  if (!page?.plan_file_id || !source?.content_hash || !item || item.unit !== "m2" || item.source_page !== page.source_page
    || !geometry.success || !surfacePolygon(geometry.data) || !pageReading.success) {
    throw conflict("Choisissez une surface mesurée sur la feuille retenue.");
  }
  if (!denominator || pageReading.data.scale.status === "unverified") {
    throw conflict("L’échelle de cette surface est à revoir.");
  }
  const checkRevision = await readPlanRevisionSelection(context, job.project_id);
  if (checkRevision(source).length > 0) {
    throw conflict("La révision de cette feuille est à vérifier dans la préparation du métré.");
  }
  const bounds = pageReading.data.size_pt.map((value) => pointsToMetres(value, denominator));
  const insidePage = ([x, y]: SurfacePoint) => x <= bounds[0] + 0.0001 && y <= bounds[1] + 0.0001;

  const record = geometryRow.data?.surface_deductions == null ? null : surfaceDeductionRecordSchema.parse(geometryRow.data.surface_deductions);
  const checkScale = (zones: readonly SurfaceZone[]) => {
    if (!surfaceDeductionScaleUsable(pageReading.data.scale, geometry.data, zones)) {
      throw conflict("L’échelle de cette surface est à revoir.");
    }
  };
  return {
    job, service, stamp, page: { ...page, plan_file_id: page.plan_file_id }, source: { ...source, content_hash: source.content_hash },
    geometry: geometry.data, pageReading: pageReading.data, denominator, insidePage, record, checkScale, conflict,
  };
}

/**
 * What the integrated assistant reads of the surface the viewer shows before proposing a deduction: the same checks as
 * a change, on the conversation's affaire (`expectedProjectId`). Reads only.
 */
export async function readSurfaceDeductionForAssistant(rawJobId: string, target: SurfaceDeductionTarget, expectedProjectId: string) {
  const context = await getAuthenticatedTakeoffContext();
  assertTakeoffOperatorActionRole(context.tenantRole);
  const jobId = parseWithSchema(takeoffJobIdSchema, rawJobId, "Identifiant du métré invalide.").toLowerCase();
  const checked = parseWithSchema(surfaceDeductionTargetSchema, target, "Surface invalide.");
  const loaded = await loadSurfaceDeductionTarget(context, jobId, checked, false, expectedProjectId);
  loaded.checkScale(loaded.record?.zones ?? []);
  const report = loaded.record ? savedSurfaceDeductionReport(loaded.record) : measureSurfaceDeductions(loaded.geometry, [], 0);
  return {
    surface: checked.item_id,
    feuille: checked.page_id,
    plan: loaded.source.document_name.slice(0, 100),
    page: loaded.page.source_page,
    revision: loaded.source.revision?.slice(0, 40) ?? null,
    surface_brute_m2: report.gross_m2,
    surface_nette_m2: report.net_m2,
    zones_deduites: report.zones.length,
    zones_max: SURFACE_DEDUCTION_LIMITS.zones,
  };
}

export async function changeSurfaceDeductions(rawJobId: string, input: unknown, expectedProjectId?: string) {
  const context = await getAuthenticatedTakeoffContext();
  assertTakeoffOperatorActionRole(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  const jobId = parseWithSchema(takeoffJobIdSchema, rawJobId, "Identifiant du métré invalide.").toLowerCase();
  const command = parseWithSchema(surfaceDeductionCommandSchema, input, "Zone à déduire invalide.");
  const invalid = (message: string) => new TakeoffError({
    status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, jobId, message, retryable: false,
  });
  const {
    job, service, stamp, page, source, geometry, denominator, insidePage, record, checkScale, conflict,
  } = await loadSurfaceDeductionTarget(context, jobId, command, command.action !== "propose", expectedProjectId);
  const previous = record?.zones ?? [];
  if (command.action === "propose") {
    checkScale(previous);
    const revision = record?.revision ?? 0;
    const empty = { action: "propose" as const, outline: null, revision, proposed_net_m2: null };
    if (!insidePage(command.point)) throw invalid("Indiquez un point sur la feuille.");
    const bytes = await readAttestedTakeoffPlan(jobId, page.plan_file_id);
    try {
      const extraction = await extractVectorPage(new Uint8Array(bytes), page.source_page);
      const outline = surfaceOutlineSchema.safeParse(proposeSurfaceDeduction(extraction, geometry, denominator, command.point));
      if (!outline.success || !outline.data.every(insidePage) || previous.length >= SURFACE_DEDUCTION_LIMITS.zones) return empty;
      const zones = [...previous, { id: "", reason: "", outline: outline.data }];
      const proposed = measureSurfaceDeductions(geometry, zones, revision);
      return { action: "propose" as const, outline: outline.data, revision, proposed_net_m2: proposed.net_m2 };
    } catch (error) {
      if (!(error instanceof VectorExtractionError)) throw error;
      if (error.reason === "incomplete") throw invalid(error.message);
      return empty;
    }
  }

  const attested = await checkAttestedTakeoffPlan(supabase, tenantId, jobId, page.plan_file_id);
  if (!attested.ok || attested.contentHash !== source.content_hash || !stamp?.data) {
    throw conflict("La copie attestée du plan a changé. Rechargez la lecture du métré.");
  }
  const readScale = (page.reading as { scale: Json }).scale;
  const write = async (deductions: Json) => {
    const { data, error } = await service.rpc("write_takeoff_surface_deductions", {
      p_tenant_id: tenantId, p_job_id: jobId, p_item_id: command.item_id, p_page_id: command.page_id,
      p_actor_id: userId, p_expected_revision: command.revision, p_dossier_stamp: stamp.data!, p_source_hash: source.content_hash!,
      p_expected_scale: readScale, p_deductions: deductions,
    });
    if (error?.message === "TAKEOFF_SURFACE_DEDUCTIONS_TOO_LARGE") {
      throw invalid("Les déductions de ce métré ont atteint leur taille maximale. Réduisez un contour ou retirez une zone.");
    }
    if (error?.message === "TAKEOFF_SURFACE_NET_ZERO") {
      throw invalid("Cette déduction ramène à zéro une contribution déjà reportée. Écartez la contribution avant de modifier son contour.");
    }
    if (error?.code === "40001") throw conflict("La contribution au poste a changé. Rechargez la mesure avant de continuer.");
    if (error) throw mapSupabaseError(error, "Impossible d’enregistrer la déduction.");
    if (!data) throw conflict("La surface, sa contribution ou la révision de sa feuille a changé. Rechargez les déductions.");
  };
  const refreshRules = () => recomputeTakeoffRulesQuietly({ tenantId,
    ...(job.estimate_version_id ? { estimateVersionId: job.estimate_version_id } : { projectId: job.project_id, jobId }),
    context: "surface_deductions",
  });
  if (command.action === "link_net") {
    if (record?.revision !== command.revision || record.net_m2 <= 0) {
      throw conflict("Actualisez le bilan et vérifiez que la surface nette est positive avant de la reporter au poste.");
    }
    checkScale(previous);
    await write({ bind_answer: command.answer_id, bind_contribution: command.contribution_id });
    await refreshRules();
    return { action: "linked" as const };
  }
  const commandDigest = createHash("sha256").update(JSON.stringify(command)).digest("hex");
  const stale = () => conflict("La surface ou la révision de sa feuille a changé. Rechargez les déductions.");
  if (record?.revision === command.revision + 1 && record.last_intent === command.intent) {
    if (record.last_command_sha256 !== commandDigest) throw stale();
    return { action: "saved" as const, report: savedSurfaceDeductionReport(record) };
  }
  if ((record?.revision ?? 0) !== command.revision) throw stale();
  const zones: SurfaceZone[] = [...previous];
  if (command.action === "save") {
    if (!command.zone.outline.every(insidePage) || !isSimpleSurfaceOutline(command.zone.outline)) {
      throw invalid("Le contour doit rester sur la feuille et ses côtés ne doivent pas se croiser.");
    }
    const index = zones.findIndex((zone) => zone.id === command.zone.id);
    if (index >= 0) zones[index] = command.zone;
    else {
      if (zones.length >= SURFACE_DEDUCTION_LIMITS.zones) throw invalid("Cette surface a atteint la limite de zones à déduire.");
      zones.push(command.zone);
    }
  } else {
    const index = zones.findIndex((zone) => zone.id === command.zone_id);
    if (index < 0) throw stale();
    zones.splice(index, 1);
  }
  checkScale(zones);
  const revision = command.revision + 1;
  const report = measureSurfaceDeductions(geometry, zones, revision);
  if (command.action === "save" && !report.zones.find((zone) => zone.id === command.zone.id)?.inside_m2) {
    throw invalid("Le contour doit couvrir une partie de la surface mesurée.");
  }
  await write({ ...report, last_intent: command.intent, last_command_sha256: commandDigest });
  await refreshRules();
  return { action: "saved" as const, report };
}
