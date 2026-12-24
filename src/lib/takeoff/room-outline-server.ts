import "server-only";

import { z } from "zod";

import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import {
  getAuthenticatedTakeoffContext,
  getTakeoffJobDetailByIdOrThrow,
  type AuthenticatedTakeoffContext,
} from "@/lib/takeoff/job-read-server";
import {
  ROOM_OUTLINE_LIMITS,
  roomOutlineBatchCandidateSchema,
  roomOutlineCommandSchema,
  roomOutlinePolygonSchema,
  type RoomOutlineCommand,
  type RoomOutlinePoint,
} from "@/lib/takeoff/room-outline-contracts";
import {
  assertAttestedRoomOutlineSheet,
  measureSavableRoomOutline,
  editRoomOutline,
  roomOutlineCommandDigest,
  roomOutlineErrors,
  roomOutlineEvidence,
  roomOutlineRuleInputs,
} from "@/lib/takeoff/room-outline-edit-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { recomputeTakeoffRulesQuietly } from "@/lib/takeoff/rules/recompute-server";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { assertTakeoffOperatorActionRole, parseWithSchema } from "@/lib/takeoff/server-helpers";
import { readSurfaceDeductionSources, surfaceDeductionSource } from "@/lib/takeoff/surface-deduction-source-server";
import { getVectorReviewPermissions } from "@/lib/takeoff/vector-review-permissions-server";
import { extractVectorPage, VectorExtractionError } from "@/lib/takeoff/vectors/extraction";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { StoredVectorItemGeometrySchema, VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";
import { TAKEOFF_VECTOR_READ_LIMITS } from "@/lib/takeoff/vectors/read-contracts";
import { readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import { proposeRoomOutlineBatch } from "@/lib/takeoff/vectors/room-outline-batch";
import {
  buildRoomOutlineGeometry,
  measureRoomOutlineArea,
  measureRoomOutlineOverlaps,
  proposeRoomOutline,
  ROOM_OUTLINE_MIN_AREA_M2,
  roomOutlineInsidePage,
  roomOutlineScaleUsable,
  roomOutlineSheetScaleUsable,
  type ExistingRoomSurface,
} from "@/lib/takeoff/vectors/room-outlines";
import type { Json } from "@/types/database";

const SURFACE_GEOMETRY_PAGE_ROWS = 500;

type GeometryWithItemRow = {
  takeoff_item_id: string;
  geometry: unknown;
  surface_deductions?: unknown;
  item?: { designation: string; is_excluded: boolean } | null;
};

const writeRoomOutlineResultSchema = z.strictObject({
  item_id: z.uuid(),
  replayed: z.boolean(),
});

function formatBounds(polygonM: readonly number[] | null) {
  if (!polygonM || polygonM.length < 6) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i + 1 < polygonM.length; i += 2) {
    const x = polygonM[i]!, y = polygonM[i + 1]!;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const round = (v: number) => Math.round(v * 100) / 100;
  return [round(minX), round(minY), round(maxX), round(maxY)] as const;
}

function existingSurfacesFromRows(rows: readonly GeometryWithItemRow[]): ExistingRoomSurface[] {
  const surfaces: ExistingRoomSurface[] = [];
  for (const row of rows) {
    if (row.item?.is_excluded) continue;
    const parsed = StoredVectorItemGeometrySchema.safeParse(row.geometry);
    if (!parsed.success || parsed.data.kind !== "surface" || !parsed.data.polygon_m || !parsed.data.area_m2) continue;
    surfaces.push({
      itemId: row.takeoff_item_id,
      designation: row.item?.designation?.trim() || "Surface mesurée",
      geometry: parsed.data,
    });
  }
  return surfaces;
}

async function readPageSurfaceGeometries(
  supabase: AuthenticatedTakeoffContext["supabase"],
  tenantId: string,
  jobId: string,
  pageId: string,
): Promise<GeometryWithItemRow[]> {
  const rows: GeometryWithItemRow[] = [];
  for (let start = 0; start < TAKEOFF_VECTOR_READ_LIMITS.geometries; start += SURFACE_GEOMETRY_PAGE_ROWS) {
    const { data, error } = await supabase
      .from("takeoff_item_geometries" as never)
      .select("takeoff_item_id,geometry,surface_deductions,item:takeoff_items(designation,is_excluded)" as never)
      .eq("tenant_id" as never, tenantId as never)
      .eq("job_id" as never, jobId as never)
      .eq("vector_page_id" as never, pageId as never)
      .order("takeoff_item_id" as never)
      .range(start, start + SURFACE_GEOMETRY_PAGE_ROWS - 1);
    if (error) throw mapSupabaseError(error, "Impossible de relire les surfaces de la feuille.");
    const batch = (data ?? []) as unknown as GeometryWithItemRow[];
    rows.push(...batch);
    if (batch.length < SURFACE_GEOMETRY_PAGE_ROWS) break;
  }
  return rows;
}

async function loadEditableRoomOutlineSheet(
  context: AuthenticatedTakeoffContext,
  jobId: string,
  pageId: string,
  includeStamp: boolean,
) {
  const { supabase, tenantId } = context;
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase, tenantId, jobId });
  const conflict = (message: string) =>
    new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, jobId, message, retryable: false });

  if (job.status !== "completed" || job.level !== "C" || !job.plan_set_id) {
    throw conflict("Ce métré ne permet pas de proposer de contours de pièces.");
  }
  if (!(await getVectorReviewPermissions(context, job)).canEditSurface) {
    throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, jobId, message: "Accès refusé.", retryable: false });
  }

  const service = createServiceRoleClient();
  const [stamp, sourceRows, pageRow, surfaceRows] = await Promise.all([
    includeStamp
      ? service.rpc("read_takeoff_surface_dossier_stamp", { p_tenant_id: tenantId, p_project_id: job.project_id })
      : null,
    readSurfaceDeductionSources(context, job),
    supabase
      .from("takeoff_vector_pages")
      .select("id,plan_file_id,source_file_name,source_page,reading")
      .eq("tenant_id", tenantId)
      .eq("job_id", jobId)
      .eq("id", pageId)
      .maybeSingle(),
    readPageSurfaceGeometries(supabase, tenantId, jobId, pageId),
  ]);

  const readError = stamp?.error ?? pageRow.error;
  if (readError) throw mapSupabaseError(readError, "Impossible de relire la feuille de plan.");

  const page = pageRow.data;
  const pageReading = VectorPageRecordSchema.safeParse(page?.reading);
  const source = page && surfaceDeductionSource(sourceRows, page);
  const denominator = pageReading.data?.scale.denominator ?? null;

  if (!page?.plan_file_id || !source?.content_hash || !pageReading.success) {
    throw conflict("Ouvrez une feuille retenue du métré pour proposer un contour de pièce.");
  }
  if (!denominator || !roomOutlineSheetScaleUsable(pageReading.data.scale)) {
    throw conflict("L’échelle de cette feuille est à revoir avant de proposer un contour de pièce.");
  }
  const checkRevision = await readPlanRevisionSelection(context, job.project_id);
  if (checkRevision(source).length > 0) {
    throw conflict("La révision de cette feuille est à vérifier dans la préparation du métré.");
  }

  const boundsM: readonly [number, number] = [
    Math.round(pointsToMetres(pageReading.data.size_pt[0], denominator) * 1000) / 1000,
    Math.round(pointsToMetres(pageReading.data.size_pt[1], denominator) * 1000) / 1000,
  ];
  const existingSurfaces = existingSurfacesFromRows(surfaceRows);

  return {
    job,
    page,
    pageReading: pageReading.data,
    source,
    denominator,
    boundsM,
    existingSurfaces,
    /** The sheet's geometry rows as read with the caller's client: a row here proves its item lies on this sheet. */
    surfaceRows,
    stamp: stamp?.data ?? null,
    service,
  };
}

export type EditableRoomOutlineSheet = Awaited<ReturnType<typeof loadEditableRoomOutlineSheet>>;

/** Reads the editable vector sheet summary for the integrated assistant's `lire_feuille_pieces` tool. */
export async function readRoomOutlineSheetForContext(
  context: AuthenticatedTakeoffContext,
  rawJobId: string,
  rawPageId: string,
  expectedProjectId?: string,
) {
  assertTakeoffOperatorActionRole(context.tenantRole);
  const jobId = parseWithSchema(takeoffJobIdSchema, rawJobId, "Identifiant du métré invalide.").toLowerCase();
  const pageId = parseWithSchema(takeoffJobIdSchema, rawPageId, "Identifiant de la feuille invalide.").toLowerCase();
  const loaded = await loadEditableRoomOutlineSheet(context, jobId, pageId, false);
  if (expectedProjectId && loaded.job.project_id !== expectedProjectId) {
    throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, jobId, message: "Accès refusé.", retryable: false });
  }
  return {
    job_id: jobId,
    feuille: pageId,
    plan: loaded.source.document_name.slice(0, 120),
    page: loaded.page.source_page,
    revision: loaded.source.revision?.slice(0, 40) ?? null,
    largeur_m: loaded.boundsM[0],
    hauteur_m: loaded.boundsM[1],
    echelle: `1/${Math.round(loaded.denominator)}`,
    surfaces: loaded.existingSurfaces.slice(0, 100).map((surface) => ({
      id: surface.itemId,
      designation: surface.designation.slice(0, 120),
      surface_m2: surface.geometry.area_m2,
      bounds_m: formatBounds(surface.geometry.polygon_m),
    })),
    surfaces_total: loaded.existingSurfaces.length,
  };
}

/**
 * Detects every closed room the sheet's vectors draw, as drafts for the estimator to review: nothing is written, not
 * even a dossier stamp. A malformed candidate is dropped rather than failing the whole sheet.
 */
async function proposeRoomOutlineBatchForSheet(jobId: string, loaded: EditableRoomOutlineSheet, limit?: number) {
  const empty = { action: "propose_batch" as const, candidates: [], total: 0, truncated: false };
  const bytes = await readAttestedTakeoffPlan(jobId, loaded.page.plan_file_id!);
  let found: ReturnType<typeof proposeRoomOutlineBatch>;
  try {
    const extraction = await extractVectorPage(new Uint8Array(bytes), loaded.page.source_page);
    found = proposeRoomOutlineBatch(extraction, loaded.denominator, loaded.boundsM, loaded.existingSurfaces, {
      ...(limit === undefined ? {} : { limit }),
      accept: (outline) => roomOutlineScaleUsable(loaded.pageReading.scale, outline),
    });
  } catch (error) {
    if (!(error instanceof VectorExtractionError)) throw error;
    if (error.reason === "incomplete") throw roomOutlineErrors(jobId).invalid(error.message);
    return empty;
  }
  const valid = found.candidates.flatMap((candidate) => {
    const parsed = roomOutlineBatchCandidateSchema.safeParse(candidate);
    return parsed.success ? [parsed.data] : [];
  });
  const candidates = valid.slice(0, limit ?? ROOM_OUTLINE_LIMITS.batchCandidates);
  // A dropped candidate is no room the estimator could validate: the total stops counting it.
  const counted = Number.isInteger(found.total) ? found.total - (found.candidates.length - valid.length) : 0;
  return {
    action: "propose_batch" as const,
    candidates,
    total: Math.max(counted, candidates.length),
    truncated: found.truncated === true,
  };
}

export async function runRoomOutlineCommand(
  context: AuthenticatedTakeoffContext,
  rawJobId: string,
  input: unknown,
  expectedProjectId?: string,
) {
  assertTakeoffOperatorActionRole(context.tenantRole);
  const { tenantId, userId } = context;
  const jobId = parseWithSchema(takeoffJobIdSchema, rawJobId, "Identifiant du métré invalide.").toLowerCase();
  const command: RoomOutlineCommand = parseWithSchema(roomOutlineCommandSchema, input, "Contour de pièce invalide.");
  const errors = roomOutlineErrors(jobId);
  const { conflict, invalid } = errors;

  // An update may replace the outline, whose area is then written under the current dossier stamp.
  const includeStamp = command.action === "save" || command.action === "update" || command.action === "remove";
  const loaded = await loadEditableRoomOutlineSheet(context, jobId, command.page_id, includeStamp);
  if (expectedProjectId && loaded.job.project_id !== expectedProjectId) throw errors.forbidden();

  if (command.action === "propose_batch") return proposeRoomOutlineBatchForSheet(jobId, loaded, command.limit);
  if (command.action === "update" || command.action === "remove") return editRoomOutline(context, jobId, loaded, command);

  const insidePage = (point: RoomOutlinePoint) => roomOutlineInsidePage([point], loaded.boundsM);

  if (command.action === "propose") {
    const hasPoint = command.point !== undefined;
    const hasOutline = command.outline !== undefined;
    if (hasPoint === hasOutline) {
      throw invalid("Indiquez soit un point dans la pièce, soit un contour fermé.");
    }
    const empty = {
      action: "propose" as const,
      outline: null,
      area_m2: null,
      overlaps: [],
      overlap_m2: 0,
    };

    let candidate: RoomOutlinePoint[] | null = null;
    if (command.point) {
      if (!insidePage(command.point)) throw invalid("Indiquez un point sur la feuille.");
      const bytes = await readAttestedTakeoffPlan(jobId, loaded.page.plan_file_id!);
      try {
        const extraction = await extractVectorPage(new Uint8Array(bytes), loaded.page.source_page);
        const found = proposeRoomOutline(extraction, loaded.denominator, loaded.boundsM, command.point);
        const parsed = roomOutlinePolygonSchema.safeParse(found);
        if (!parsed.success) return empty;
        candidate = parsed.data;
      } catch (error) {
        if (!(error instanceof VectorExtractionError)) throw error;
        if (error.reason === "incomplete") throw invalid(error.message);
        return empty;
      }
    } else if (command.outline) {
      measureSavableRoomOutline(command.outline, loaded.boundsM, errors);
      candidate = command.outline;
    }

    if (!candidate) return empty;
    if (!roomOutlineScaleUsable(loaded.pageReading.scale, candidate)) {
      throw conflict("L’échelle de cette zone est à revoir avant de mesurer la pièce.");
    }
    const areaM2 = measureRoomOutlineArea(candidate);
    if (areaM2 < ROOM_OUTLINE_MIN_AREA_M2) return empty;
    const { overlaps, overlap_m2 } = measureRoomOutlineOverlaps(candidate, loaded.existingSurfaces);
    return {
      action: "propose" as const,
      outline: candidate,
      area_m2: areaM2,
      overlaps,
      overlap_m2,
    };
  }

  // Save (explicitly validated by the estimator on screen).
  const areaM2 = measureSavableRoomOutline(command.outline, loaded.boundsM, errors);
  if (!roomOutlineScaleUsable(loaded.pageReading.scale, command.outline)) {
    throw conflict("L’échelle de cette zone est à revoir avant d’enregistrer la pièce.");
  }
  const attested = await assertAttestedRoomOutlineSheet(context, jobId, loaded, errors);

  const finishTag = command.finish_tag?.trim() || null;
  const note = command.note?.trim() || null;
  const geometry = buildRoomOutlineGeometry(command.outline, areaM2, loaded.pageReading);

  const commandDigest = roomOutlineCommandDigest(command);
  const ruleInputs = roomOutlineRuleInputs(command.designation, areaM2);
  const metadata: Record<string, Json> = {
    source_document: {
      kind: "plan_file",
      plan_file_id: loaded.page.plan_file_id!,
    },
    ...(ruleInputs ? { rule_inputs: ruleInputs as unknown as Json } : {}),
    ...(finishTag ? { finish_tag: finishTag } : {}),
    ...(note ? { note } : {}),
  };

  const readScale = (loaded.page.reading as { scale: Json }).scale;
  const { data, error } = await loaded.service.rpc("write_takeoff_room_outline", {
    p_tenant_id: tenantId,
    p_job_id: jobId,
    p_page_id: command.page_id,
    p_actor_id: userId,
    p_dossier_stamp: attested.stamp,
    p_source_hash: attested.sourceHash,
    p_expected_scale: readScale,
    p_intent: command.intent,
    p_command_sha256: commandDigest,
    p_designation: command.designation,
    p_area_m2: areaM2,
    p_evidence: roomOutlineEvidence(finishTag, note),
    p_metadata: metadata,
    p_geometry: geometry as unknown as Json,
  });

  if (error?.message === "TAKEOFF_ROOM_OUTLINE_LIMIT_REACHED") {
    throw invalid("Cette feuille a atteint la limite de contours de pièces enregistrés.");
  }
  if (error?.message === "TAKEOFF_ROOM_OUTLINE_INVALID" || error?.message === "TAKEOFF_ROOM_OUTLINE_AREA_INVALID") {
    throw invalid("Le contour de pièce ou sa surface est invalide.");
  }
  if (error) throw mapSupabaseError(error as never, "Impossible d’enregistrer le contour de pièce.");
  const saved = writeRoomOutlineResultSchema.safeParse(data);
  if (!saved.success) {
    throw conflict("La feuille, son échelle ou sa révision a changé. Rechargez le plan.");
  }

  const { overlaps, overlap_m2 } = measureRoomOutlineOverlaps(
    command.outline,
    loaded.existingSurfaces.filter((surface) => surface.itemId !== saved.data.item_id),
  );

  if (!saved.data.replayed) {
    await recomputeTakeoffRulesQuietly({
      tenantId,
      ...(loaded.job.estimate_version_id
        ? { estimateVersionId: loaded.job.estimate_version_id }
        : { projectId: loaded.job.project_id, jobId }),
      context: "room_outline_saved",
    });
  }

  return {
    action: "saved" as const,
    item_id: saved.data.item_id,
    page_id: command.page_id,
    designation: command.designation,
    finish_tag: finishTag,
    area_m2: areaM2,
    geometry,
    overlaps,
    overlap_m2,
    replayed: saved.data.replayed,
  };
}

export async function handleRoomOutlineCommand(rawJobId: string, input: unknown) {
  const context = await getAuthenticatedTakeoffContext();
  return runRoomOutlineCommand(context, rawJobId, input);
}
