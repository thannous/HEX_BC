import { browserStorageUrl } from "@/lib/supabase/browser-storage-url";
import "server-only";

import { createHash } from "node:crypto";
import { mapSupabaseError } from "@/lib/http/api-response";
import { ifNoneMatchHits, storedDigestEntityTag } from "@/lib/http/entity-tag";
import { PLAN_FILES_BUCKET, TAKEOFF_FILES_BUCKET } from "@/lib/storage/buckets";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { matchesAttestedPlanFile, sealedTakeoffPlanSources } from "@/lib/takeoff/attested-plan-source";
import { TakeoffError, TakeoffErrorCode, toTakeoffError } from "@/lib/takeoff/errors";
import { readConfidenceDoubts, RULE_NOT_APPLIED } from "@/lib/takeoff/confidence-doubts";
import {
  getAuthenticatedTakeoffContext,
  getTakeoffJobDetailByIdOrThrow,
  type AuthenticatedTakeoffContext,
  type TakeoffJobDetailRow,
} from "@/lib/takeoff/job-read-server";
import { PLAN_FILE_MAX_SIZE_BYTES } from "@/lib/takeoff/plans";
import { readPreparationRecord } from "@/lib/takeoff/preparation-repository";
import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import { ambiguousOldTraceItems, pipeTraceExcluded, pipeTraceSheet } from "@/lib/takeoff/pipe-trace-sheet-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { savedSurfaceDeductionReport, surfaceDeductionRecordSchema, type SurfaceDeductionRecord } from "@/lib/takeoff/surface-deduction-contracts";
import { surfaceDeductionScaleUsable } from "@/lib/takeoff/surface-deduction-scale";
import { retainedSurfaceLabels, type VisibleSurface } from "@/lib/takeoff/retained-surface-labels-server";
import { getVectorReviewPermissions, readSurfaceDeductionSources, surfaceDeductionSource } from "@/lib/takeoff/surface-deduction-source-server";
import { surfacePolygon } from "@/lib/takeoff/vectors/surface-deductions";
import { takeoffJobIdSchema } from "@/lib/takeoff/schemas";
import { parseWithSchema } from "@/lib/takeoff/server-helpers";
import { geometryWeight, StoredVectorItemGeometrySchema, VectorPageRecordSchema } from "@/lib/takeoff/vectors/persistence";
import { TAKEOFF_VECTOR_READ_LIMITS, takeoffVectorReadingResponseSchema, type TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { ROOM_OUTLINE_GROUP_ID } from "@/lib/takeoff/vectors/room-outlines";

// Reads a job's vector reading for the review viewer (TI-662) with the user's
// session: the job must be readable (404 otherwise, as the job detail), and the
// RLS of takeoff_vector_pages and takeoff_item_geometries applies the same
// estimate access. Rows that fail their versioned schema fail the read.
// Geometries are read in pages of GEOMETRY_PAGE_ROWS (under the API's
// max_rows of 1000) with an exact count: never a silent cut. Over the limits
// of read-contracts.ts the read is refused (413). Pages read from the job's own
// upload (no plan file) come with that PDF's signed URL, for the viewer.

type PageRow = { id: string; plan_file_id: string | null; source_file_name: string | null; source_page: number; reading: unknown };
type GeometryRow = {
  takeoff_item_id: string;
  vector_page_id: string;
  geometry: unknown;
  surface_deductions: unknown;
  item?: {
    designation: string;
    exclusion_reason: string | null;
    is_excluded: boolean;
    metadata?: unknown;
    updated_at?: string | null;
    quantity?: number | string | null;
    unit?: string | null;
  } | null;
};

/**
 * The doubts an included vector line records (every code it knows), RULE_NOT_APPLIED for a network or insulation line
 * read before the rule; none for another line, or one the member cannot read.
 */
function lineDoubts(item: GeometryRow["item"], geometry: unknown) {
  if (!item || item.is_excluded) return null;
  const read = readConfidenceDoubts(item.metadata);
  if (read) return read.doubts;
  const kind = (geometry as { kind?: unknown } | null)?.kind;
  return kind === "network" || kind === "insulation" ? [RULE_NOT_APPLIED] as const : null;
}

/** An included item's quantity and unit as they now are, when both are readable. */
function currentQuantity(item: GeometryRow["item"]) {
  const quantity = item?.quantity === null || item?.quantity === undefined ? Number.NaN : Number(item.quantity);
  return item && !item.is_excluded && Number.isFinite(quantity) && typeof item.unit === "string" && item.unit
    ? { quantity, unit: item.unit } : null;
}

function readMetadataText(metadata: unknown, key: string): string | undefined {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return undefined;
  const raw = (metadata as Record<string, unknown>)[key];
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readRoomOutlineMeta(
  item: GeometryRow["item"],
  geometry: Record<string, unknown> | null,
): { updated_at: string; note: string | null } | undefined {
  if (!item || item.is_excluded !== false || typeof item.updated_at !== "string" || !item.updated_at) return undefined;
  if (!item.metadata || typeof item.metadata !== "object" || Array.isArray(item.metadata)) return undefined;
  if ((item.metadata as Record<string, unknown>).source !== "room_outline_proposal") return undefined;
  if (geometry?.kind !== "surface" || !Array.isArray(geometry.groups) || !geometry.groups.includes(ROOM_OUTLINE_GROUP_ID)) {
    return undefined;
  }
  return {
    updated_at: item.updated_at,
    note: readMetadataText(item.metadata, "note") ?? null,
  };
}

const GEOMETRY_PAGE_ROWS = 500;
/** Life of a direct upload's signed URL, as a plan file's (plans.ts): the viewer opens the PDF as soon as it reads the pages. */
const SOURCE_URL_TTL_SECONDS = 60 * 10;

async function hasAttestedPlanScope(supabase: AuthenticatedTakeoffContext["supabase"], tenantId: string, jobId: string,
  job: { plan_set_id?: string | null; estimate_version_id: string | null }) {
  if (!job.plan_set_id) return false;
  if (job.estimate_version_id === null) return true;
  const { data: sent, error: sentError } = await supabase.rpc("has_takeoff_send_attestation", {
    p_tenant_id: tenantId, p_job_id: jobId,
  });
  if (sentError) readError(jobId, "Impossible de lire l’envoi du métré.", sentError);
  if (sent) return true;
  // A poste send can also attach an affaire's original analysis to its first draft.
  const byItem = await supabase.from("takeoff_item_send_receipts").select("id")
    .eq("tenant_id", tenantId).eq("job_id", jobId).eq("command_kind", "send").limit(1).maybeSingle();
  if (byItem.error) readError(jobId, "Impossible de lire l’envoi des postes du plan.", byItem.error);
  return Boolean(byItem.data);
}

/** The job's row the attested plan's check reads: its plan set, its whole preparation (validated whole) and its version. */
export type AttestedPlanJob = { plan_set_id: string | null; preparation_snapshot: unknown; estimate_version_id: string | null } | null;

async function readAttestedPlanJob(supabase: AuthenticatedTakeoffContext["supabase"], tenantId: string, jobId: string) {
  const { data: job, error } = await supabase.from("takeoff_jobs").select("plan_set_id,preparation_snapshot,estimate_version_id")
    .eq("id", jobId).eq("tenant_id", tenantId).maybeSingle();
  if (error) readError(jobId, "Impossible de lire le métré du plan.", error);
  return job;
}

/**
 * Whether the attested bytes of a plan a takeoff sealed can be served to this member, and what they must be: the one rule
 * of the byte route below and of the detail of an item (item-detail-plan-server.ts), checked with the member's session up
 * to the object itself. `copy_unreadable`: the sealed copy's row is not readable by this member (gone, or hidden by the
 * plan centre's rule); `not_attested`: the takeoff never attested its plans (launched on a version and never sent), or its
 * plan is not one of its sealed, confirmed plans. `read`: the job's row as the caller just read it with this member's
 * session in this tenant (`null` for none), instead of reading it again.
 */
export async function checkAttestedTakeoffPlan(supabase: AuthenticatedTakeoffContext["supabase"], tenantId: string, jobId: string,
  fileId: string, read?: AttestedPlanJob): Promise<{ ok: true; filePath: string; contentHash: string; generation: string | null }
  | { ok: false; reason: "not_attested" | "copy_unreadable" }> {
  const job = read ?? await readAttestedPlanJob(supabase, tenantId, jobId);
  if (!job?.plan_set_id || !job.preparation_snapshot || !await hasAttestedPlanScope(supabase, tenantId, jobId, job)) {
    return { ok: false, reason: "not_attested" };
  }

  const source = sealedTakeoffPlanSources(job.plan_set_id, job.preparation_snapshot).find(candidate => candidate.document_id === fileId);
  if (!source?.content_hash || !source.file_path) return { ok: false, reason: "not_attested" };
  const { data: file, error: fileError } = await supabase.from("plan_files").select("file_path,file_name,metadata")
    .eq("id", fileId).eq("tenant_id", tenantId).eq("plan_set_id", job.plan_set_id).maybeSingle();
  if (fileError) readError(jobId, "Impossible de lire le plan du métré.", fileError);
  if (!file || !matchesAttestedPlanFile(tenantId, job.plan_set_id, fileId, source, file)) return { ok: false, reason: "copy_unreadable" };
  // The copy's own generation, as the member reads its row: never a date, nothing for a copy they may not read.
  const generation = (file.metadata && typeof file.metadata === "object" ? file.metadata as Record<string, unknown> : {}).intake_generation;
  return { ok: true, filePath: file.file_path, contentHash: source.content_hash,
    generation: typeof generation === "string" || typeof generation === "number" ? String(generation) : null };
}

/**
 * A plan the byte route serves: the attested digest, the entity tag that vouches for the member's copy (none when nothing
 * but reading the bytes can: then nothing is kept), and the bytes unless the member's copy is already these.
 */
export type AttestedPlanOpening = { contentHash: string; entityTag: string | null }
  & ({ notModified: true } | { notModified: false; bytes: Blob });

/**
 * The identity of a stored object as Storage describes it: its version, a new one at each upload (an upsert to the same
 * path included), with its etag, date and size. None without a version: the object's bytes then vouch for themselves only.
 */
function storedObjectIdentity(stored: { version?: string | null; etag?: string | null; lastModified?: string | null; size?: number | null }) {
  if (typeof stored.version !== "string" || !stored.version) return null;
  return JSON.stringify([stored.version, stored.etag ?? null, stored.lastModified ?? null, stored.size ?? null]);
}

/**
 * The attested bytes of a plan, as the byte route serves them. The member's rights are checked first, as for every read
 * (checkAttestedTakeoffPlan); then the stored object's description is read (a deleted object fails here, as a cold read).
 * Its entity tag joins the attested digest to the object's own identity (storedDigestEntityTag): when `ifNoneMatch` names
 * it, the member's copy is the one a 200 sent after checking these very bytes, and nothing is downloaded. Otherwise the
 * object is read with `signal`, its digest checked as it streams, and the bytes kept as one Blob, never copied whole.
 */
export async function openAttestedTakeoffPlan(jobId: string, fileId: string,
  options: { ifNoneMatch?: string | null; signal?: AbortSignal } = {}): Promise<AttestedPlanOpening> {
  jobId = parseWithSchema(takeoffJobIdSchema, jobId, "Identifiant du métré invalide.").toLowerCase();
  fileId = parseWithSchema(takeoffJobIdSchema, fileId, "Identifiant du plan invalide.").toLowerCase();
  const { supabase, tenantId } = await getAuthenticatedTakeoffContext();
  const missing = () => new TakeoffError({ status: 404, code: TakeoffErrorCode.NOT_FOUND,
    message: "Le plan d’origine n’est plus disponible.", retryable: false, jobId });
  const attested = await checkAttestedTakeoffPlan(supabase, tenantId, jobId, fileId);
  if (!attested.ok) throw missing();
  const { contentHash } = attested;

  // Return the very bytes we verified. A URL for this key could serve a replacement after the check. The stored size is
  // read first, so that an object larger than a plan may be is never downloaded into memory.
  const storage = createServiceRoleClient().storage.from(PLAN_FILES_BUCKET);
  const { data: stored, error: infoError } = await storage.info(attested.filePath);
  const storedSize = stored?.size ?? 0;
  if (infoError || !stored || !(storedSize > 0) || storedSize > PLAN_FILE_MAX_SIZE_BYTES) throw missing();
  const identity = storedObjectIdentity(stored);
  const entityTag = identity ? storedDigestEntityTag(contentHash, identity) : null;
  if (entityTag && ifNoneMatchHits(options.ifNoneMatch ?? null, entityTag)) return { contentHash, entityTag, notModified: true };
  const { data: blob, error: storageError } = await storage.download(attested.filePath, undefined, { signal: options.signal });
  if (storageError || !blob || blob.size !== storedSize) throw missing();
  // Hashed as it streams, a slice at a time: the bytes stay in the one Blob the response then streams.
  const digest = createHash("sha256");
  for await (const chunk of blob.stream()) digest.update(chunk);
  if (digest.digest("hex") !== contentHash) throw missing();
  return { contentHash, entityTag, notModified: false, bytes: blob };
}

/**
 * The attested bytes of a plan, for the server's own readers (searches, outlines, traces): always read and verified.
 * `signal` (the member left) stops the download.
 */
export async function readAttestedTakeoffPlan(jobId: string, fileId: string, signal?: AbortSignal): Promise<ArrayBuffer> {
  const opened = await openAttestedTakeoffPlan(jobId, fileId, { signal });
  if (opened.notModified) throw new Error("Lecture du plan attendue.");
  return opened.bytes.arrayBuffer();
}

function tooLarge(jobId: string): never {
  throw new TakeoffError({ status: 413, code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE, message: "La lecture vectorielle de ce métré dépasse la taille affichée.",
    retryable: false, jobId });
}

function readError(jobId: string, message: string, error: unknown): never {
  throw toTakeoffError(mapSupabaseError(error as never, message), { fallbackCode: TakeoffErrorCode.INTERNAL_ERROR, retryable: false, jobId });
}

/**
 * Signed URL of the PDF the job was created with, when pages were read from it
 * (plan_file_id null). Signed with the user's session: the Storage policy of
 * takeoff-files checks the current tenant, that the object is this job's
 * source_file_path and the estimate access. The path is the job row's, never
 * the client's. Null for a plan-set job (its source_file_path is a plan file's)
 * or when Storage refuses or misses the object: the viewer then says so.
 */
async function jobUploadUrl(context: AuthenticatedTakeoffContext, job: TakeoffJobDetailRow, pages: readonly PageRow[]) {
  if (job.plan_set_id || !job.source_file_path || !pages.some((page) => page.plan_file_id === null)) return null;
  const { data, error } = await context.supabase.storage.from(TAKEOFF_FILES_BUCKET).createSignedUrl(job.source_file_path, SOURCE_URL_TTL_SECONDS);
  if (error || !data?.signedUrl) {
    console.error("takeoff.vector.source_url_failed", { job_id: job.id, tenant_id: context.tenantId, message: (error?.message ?? "URL absente").slice(0, 200) });
    return null;
  }
  return browserStorageUrl(data.signedUrl);
}

export async function getTakeoffVectorReading(jobId: string): Promise<TakeoffVectorReadingResponse> {
  const context = await getAuthenticatedTakeoffContext();
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase: context.supabase, tenantId: context.tenantId, jobId });
  const { data: pages, error: pagesError } = await context.supabase.from("takeoff_vector_pages" as never)
    .select("id,plan_file_id,source_file_name,source_page,reading" as never)
    .eq("tenant_id" as never, context.tenantId as never).eq("job_id" as never, jobId as never)
    .order("source_file_name" as never).order("source_page" as never).range(0, TAKEOFF_VECTOR_READ_LIMITS.pages);
  if (pagesError) readError(jobId, "Impossible de charger la lecture vectorielle du métré.", pagesError);
  const pageRows = (pages ?? []) as unknown as PageRow[];
  if (pageRows.length > TAKEOFF_VECTOR_READ_LIMITS.pages) tooLarge(jobId);
  const geometryRows: GeometryRow[] = [];
  let segments = 0;
  const surfacePages = new Set<string>();
  const networkPages = new Set<string>();
  for (let start = 0; ; start += GEOMETRY_PAGE_ROWS) {
    const { data, error, count } = await context.supabase.from("takeoff_item_geometries" as never)
      .select("takeoff_item_id,vector_page_id,geometry,surface_deductions,item:takeoff_items(designation,exclusion_reason,is_excluded,metadata,updated_at,quantity,unit)" as never, { count: "exact" })
      .eq("tenant_id" as never, context.tenantId as never).eq("job_id" as never, jobId as never)
      .order("takeoff_item_id" as never).range(start, start + GEOMETRY_PAGE_ROWS - 1);
    if (error) readError(jobId, "Impossible de charger la géométrie du métré.", error);
    if (count === null || count === undefined) readError(jobId, "Impossible de compter la géométrie du métré.", null);
    if (count > TAKEOFF_VECTOR_READ_LIMITS.geometries) tooLarge(jobId);
    const batch = (data ?? []) as unknown as GeometryRow[];
    for (const row of batch) {
      // A room polygon counts one edge per x, y pair against the same budget as the centrelines (geometryWeight, as the worker's budget).
      const geometry = row.geometry as { kind?: string; segments_m?: unknown; polygon_m?: unknown; holes_m?: unknown } | null;
      const polygon = Array.isArray(geometry?.polygon_m) ? geometry.polygon_m : null;
      segments += geometryWeight({ segments_m: Array.isArray(geometry?.segments_m) ? geometry.segments_m : [], polygon_m: polygon,
        holes_m: Array.isArray(geometry?.holes_m) ? geometry.holes_m.filter(Array.isArray) : undefined });
      if (geometry?.kind === "network") networkPages.add(row.vector_page_id);
      if (geometry?.kind === "surface" && polygon && polygon.length >= 6) surfacePages.add(row.vector_page_id);
    }
    if (segments > TAKEOFF_VECTOR_READ_LIMITS.segments) tooLarge(jobId);
    geometryRows.push(...batch);
    if (geometryRows.length >= count) break;
    // A short page before the count: rows changed during the read.
    if (batch.length < GEOMETRY_PAGE_ROWS) readError(jobId, "Lecture incomplète de la géométrie du métré.", null);
  }
  const savedReports = new Map<string, SurfaceDeductionRecord>();
  const visibleSurfaces = new Map<string, VisibleSurface>();
  for (const row of geometryRows) {
    if (row.surface_deductions == null) continue;
    const report = surfaceDeductionRecordSchema.parse(row.surface_deductions);
    savedReports.set(row.takeoff_item_id, report);
    if (row.item && surfacePages.has(row.vector_page_id)) visibleSurfaces.set(row.takeoff_item_id, {
      pageId: row.vector_page_id, revision: report.revision, net_m2: report.net_m2,
    });
  }
  // The reads that depend only on the job, its pages and its geometry start now; each is awaited in its turn below.
  const labelsRead = retainedSurfaceLabels(context, jobId, visibleSurfaces);
  const downloadUrlRead = jobUploadUrl(context, job, pageRows);
  labelsRead.catch(() => undefined);
  downloadUrlRead.catch(() => undefined);
  // A takeoff of an affaire draws the plans it attested, before its send and after (lot 2 M2): its marks were measured
  // on those bytes, and a reader who cannot open the plan centre (a director) still sees them.
  const attestedPlans = await hasAttestedPlanScope(context.supabase, context.tenantId, jobId, job);
  const surfaceSources = pageRows.length === 0 || !attestedPlans ? null : await readSurfaceDeductionSources(context, job);
  const preparation = networkPages.size > 0 && surfaceSources?.size ? await readPreparationRecord(context, job.project_id) : undefined;
  const draft = takeoffPreparationSchema.safeParse(preparation?.draft);
  const currentSources = new Map(draft.success ? draft.data.sources.map(s => [s.document_id,s]) : []);
  const [revisionSelection, permissions] = surfaceSources?.size
    ? await Promise.all([readPlanRevisionSelection(context, job.project_id, preparation), getVectorReviewPermissions(context, job)])
    : [null, null];
  const boundLabels = await labelsRead;
  const sourceDownloadUrl = await downloadUrlRead;
  const parsed = takeoffVectorReadingResponseSchema.safeParse({
    job_id: jobId,
    source_download_url: sourceDownloadUrl,
    attested_plans: attestedPlans,
    pages: pageRows.map((page) => {
      const validated = VectorPageRecordSchema.safeParse(page.reading);
      if (!validated.success) readError(jobId, "Lecture vectorielle invalide en base.", validated.error);
      const reading = validated.data;
      const sheetSource = surfaceSources ? surfaceDeductionSource(surfaceSources, page) : undefined;
      const source = surfacePages.has(page.id) ? sheetSource : undefined;
      const hasNetworks = networkPages.has(page.id);
      const networkSource = hasNetworks ? sheetSource : undefined;
      const geometries = geometryRows.filter(row => row.vector_page_id === page.id);
      const ambiguous = ambiguousOldTraceItems(geometries, reading.reading_version);
      const rows = geometries.map(row => {
        const excluded = ambiguous.has(row.takeoff_item_id)
          || pipeTraceExcluded(row.item?.designation ?? null, row.item?.exclusion_reason ?? null, row.geometry);
        return { ...row, ...(excluded && { pipe_trace_excluded: true as const }) };
      });
      const traceSheet = networkSource?.content_hash && revisionSelection
        ? pipeTraceSheet(networkSource, currentSources.get(networkSource.document_id), page.id, page.source_page,
          reading, revisionSelection(networkSource).length === 0, permissions?.canValidatePipeTrace === true, rows)
        : null;
      const scale = sheetSource ? reading.scale : null;
      const scaleUsable = Boolean(scale?.denominator && scale.status !== "unverified" && scale.status !== "zoned");
      return {
        id: page.id, plan_file_id: page.plan_file_id, source_file_name: page.source_file_name, source_page: page.source_page, reading,
        ...(sheetSource?.content_hash && /^[0-9a-f]{64}$/.test(sheetSource.content_hash) && { source_sha256: sheetSource.content_hash }),
        ...(traceSheet && { pipe_trace_sheet: { ...traceSheet, requires_reread: ambiguous.size > 0 } }),
        ...(sheetSource && revisionSelection && { surface_sheet: {
          name: sheetSource.document_name, index: sheetSource.revision,
          retained: revisionSelection(sheetSource).length === 0, can_edit: permissions?.canEditSurface === true && scaleUsable, scale_usable: scaleUsable,
        } }),
        items: rows.map((row) => {
          const saved = savedReports.get(row.takeoff_item_id);
          const mayHaveSurface = source && (row.geometry as { kind?: string } | null)?.kind === "surface";
          const stored = row.geometry as Record<string, unknown> | null;
          const { calibration_outline_m, ...visible } = stored ?? {};
          const drawing = calibration_outline_m === undefined ? stored : visible;
          const geometry = mayHaveSurface ? StoredVectorItemGeometrySchema.parse(stored) : null;
          const usable = geometry && scale ? surfaceDeductionScaleUsable(scale, geometry, saved?.zones ?? []) : false;
          const finishTag = row.item?.is_excluded === false ? readMetadataText(row.item.metadata, "finish_tag") : undefined;
          const roomOutline = readRoomOutlineMeta(row.item, stored);
          const current = currentQuantity(row.item);
          const doubts = lineDoubts(row.item, stored);
          return { takeoff_item_id: row.takeoff_item_id, geometry: drawing,
            ...(row.item?.is_excluded === false && { dxf_label: row.item.designation }),
            ...(row.item && typeof row.item.is_excluded === "boolean" && { is_excluded: row.item.is_excluded }),
            ...(current && { current_quantity: current }),
            ...(doubts && { confidence_doubts: [...doubts] }),
            ...(usable && boundLabels.has(row.takeoff_item_id) && { bound_surface_label: boundLabels.get(row.takeoff_item_id) }),
            ...(finishTag && { finish_tag: finishTag }),
            ...(roomOutline && { room_outline: roomOutline }),
            ...(row.pipe_trace_excluded && { pipe_trace_excluded: true }),
            ...(geometry && { surface_scale_usable: usable }),
            ...(geometry && usable && surfacePolygon(geometry) && { can_deduct_surface: true as const }),
            ...(saved && { surface_deductions: savedSurfaceDeductionReport(saved) }) };
        }),
      };
    }),
  });
  if (!parsed.success) {
    throw new TakeoffError({ status: 500, code: TakeoffErrorCode.INTERNAL_ERROR, message: "Lecture vectorielle invalide en base.", retryable: false, jobId });
  }
  return parsed.data;
}
