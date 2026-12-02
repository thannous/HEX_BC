import "server-only";

import { createHash } from "node:crypto";

import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { getAuthenticatedTakeoffContext, getTakeoffJobDetailByIdOrThrow } from "@/lib/takeoff/job-read-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { assertTakeoffOperatorActionRole, parseWithSchema } from "@/lib/takeoff/server-helpers";
import {
  SURFACE_DEDUCTION_LIMITS,
  savedSurfaceDeductionReport,
  surfaceDeductionCommandSchema,
  surfaceDeductionRecordSchema,
  surfaceOutlineSchema,
  type SurfacePoint,
  type SurfaceZone,
} from "@/lib/takeoff/surface-deduction-contracts";
import { mayEditSurfaceDeductions, readSurfaceDeductionSources, surfaceDeductionSource } from "@/lib/takeoff/surface-deduction-source-server";
import { surfaceScaleUsable } from "@/lib/takeoff/vectors/calibration-check";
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

export async function changeSurfaceDeductions(rawJobId: string, input: unknown) {
  const context = await getAuthenticatedTakeoffContext();
  assertTakeoffOperatorActionRole(context.tenantRole);
  const { supabase, tenantId, userId } = context;
  const jobId = parseWithSchema(takeoffJobIdSchema, rawJobId, "Identifiant du métré invalide.").toLowerCase();
  const command = parseWithSchema(surfaceDeductionCommandSchema, input, "Zone à déduire invalide.");
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase, tenantId, jobId });
  const conflict = (message: string) => new TakeoffError({
    status: 409, code: TakeoffErrorCode.CONFLICT, jobId, message, retryable: false,
  });
  const invalid = (message: string) => new TakeoffError({
    status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, jobId, message, retryable: false,
  });
  if (job.status !== "completed" || job.level !== "C" || !job.plan_set_id) {
    throw conflict("Ce métré ne permet plus de modifier des zones à déduire.");
  }

  if (!await mayEditSurfaceDeductions(context, job)) {
    throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, jobId, message: "Accès refusé.", retryable: false });
  }
  const service = createServiceRoleClient();
  // Read the same dossier fingerprint as the revision rules before reading their inputs.
  // The write checks the fingerprint again in its transaction.
  const [stamp, sourceRows, geometryRow, pageRow, itemRow] = await Promise.all([
    command.action === "propose" ? null : service.rpc("read_takeoff_surface_dossier_stamp", {
      p_tenant_id: tenantId, p_project_id: job.project_id,
    }),
    readSurfaceDeductionSources(context, job),
    supabase.from("takeoff_item_geometries").select("geometry,surface_deductions")
      .eq("tenant_id", tenantId).eq("job_id", jobId).eq("takeoff_item_id", command.item_id).eq("vector_page_id", command.page_id).maybeSingle(),
    supabase.from("takeoff_vector_pages").select("plan_file_id,source_page,reading")
      .eq("tenant_id", tenantId).eq("job_id", jobId).eq("id", command.page_id).maybeSingle(),
    supabase.from("takeoff_items").select("unit,source_page")
      .eq("tenant_id", tenantId).eq("job_id", jobId).eq("id", command.item_id).maybeSingle(),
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
  if (!denominator || !surfaceScaleUsable(pageReading.data.scale, geometry.data)) {
    throw conflict("L’échelle de cette surface est à revoir.");
  }
  const checkRevision = await readPlanRevisionSelection(context, job.project_id);
  if (checkRevision(source).length > 0) {
    throw conflict("La révision de cette feuille est à vérifier dans la préparation du métré.");
  }
  const bounds = pageReading.data.size_pt.map((value) => pointsToMetres(value, denominator));
  const insidePage = ([x, y]: SurfacePoint) => x <= bounds[0] + 0.0001 && y <= bounds[1] + 0.0001;

  if (command.action === "propose") {
    if (!insidePage(command.point)) throw invalid("Indiquez un point sur la feuille.");
    const bytes = await readAttestedTakeoffPlan(jobId, page.plan_file_id);
    try {
      const extraction = await extractVectorPage(new Uint8Array(bytes), page.source_page);
      const outline = surfaceOutlineSchema.safeParse(proposeSurfaceDeduction(extraction, geometry.data, denominator, command.point));
      return { action: "propose" as const, outline: outline.success && outline.data.every(insidePage) ? outline.data : null };
    } catch (error) {
      if (!(error instanceof VectorExtractionError)) throw error;
      return { action: "propose" as const, outline: null };
    }
  }

  const attested = await checkAttestedTakeoffPlan(supabase, tenantId, jobId, page.plan_file_id);
  if (!attested.ok || attested.contentHash !== source.content_hash || !stamp?.data) {
    throw conflict("La copie attestée du plan a changé. Rechargez la lecture du métré.");
  }
  const commandDigest = createHash("sha256").update(JSON.stringify(command)).digest("hex");
  const record = geometryRow.data?.surface_deductions == null ? null : surfaceDeductionRecordSchema.parse(geometryRow.data.surface_deductions);
  const previous = record?.zones ?? [];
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
  const revision = command.revision + 1;
  const report = measureSurfaceDeductions(geometry.data, zones, revision);
  if (command.action === "save" && !report.zones.find((zone) => zone.id === command.zone.id)?.inside_m2) {
    throw invalid("Le contour doit couvrir une partie de la surface mesurée.");
  }
  const { data, error } = await service.rpc("write_takeoff_surface_deductions", {
    p_tenant_id: tenantId, p_job_id: jobId, p_item_id: command.item_id, p_page_id: command.page_id,
    p_actor_id: userId, p_expected_revision: command.revision, p_expected_scale: pageReading.data.scale, p_dossier_stamp: stamp.data, p_source_hash: source.content_hash,
    p_deductions: { ...report, last_intent: command.intent, last_command_sha256: commandDigest } as Json,
  });
  if (error?.message === "TAKEOFF_SURFACE_DEDUCTIONS_TOO_LARGE") {
    throw invalid("Les déductions de ce métré ont atteint leur taille maximale. Réduisez un contour ou retirez une zone.");
  }
  if (error) throw mapSupabaseError(error, "Impossible d’enregistrer la déduction.");
  if (!data) throw stale();
  return { action: "saved" as const, report };
}
