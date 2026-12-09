import { browserStorageUrl } from "@/lib/supabase/browser-storage-url";
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { ApiError } from "@/lib/http/api-error";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { mapSupabaseError, notFound, unprocessableEntity } from "@/lib/http/api-response";
import { readAllRows } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { ItemDetailPlanRequest, ItemDetailPlanView } from "@/lib/takeoff/item-detail-contracts";
import { getAuthenticatedTakeoffContext, type AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { getPlanFileDisplayName } from "@/lib/takeoff/plan-file-display-name";
import { areasForPlan, takeoffPlanAreasSchema, type TakeoffPlanArea } from "@/lib/takeoff/plan-areas";
import { createPlanFileDownloadUrl, getPlanFileDetail, getStorageErrorStatus, isMissingStorageObjectError } from "@/lib/takeoff/plans";
import { parsePreparationSnapshot } from "@/lib/takeoff/preparation-source-loader";
import { recordedCopySources, recordedPlanPieces } from "@/lib/takeoff/relaunch-plan-copies-server";
import { checkAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import type { Database } from "@/types/database";

/**
 * The plan the detail of an item shows (lot 5), resolved by the server in the affaire the member reads, never from what
 * the address claims, and only as the route that serves its bytes would serve them to this member:
 * - the takeoff module must be on for the tenant, as for both byte routes (getAuthenticatedTakeoffContext);
 * - with a reading (a job of this affaire the member may read), the copy that analysis sealed for that plan, its digest
 *   and pages, even since replaced; « attested » only when the attested bytes' route would serve them
 *   (checkAttestedTakeoffPlan, its own rule), else the original is said unavailable, never replaced by another copy;
 * - without one, the plan retained in the dossier: the one current copy of its piece (or the copy uploaded to the plan
 *   set), as the plan-location reader decides it for the member, signed by the plan centre's own read (getPlanFileDetail)
 *   at this request; a generation named must still be the copy's; its digest is the one the affaire's confirmed
 *   preparation gives that very copy (the copy a tracé is then laid on), else none;
 * - a copy that exists but that the plan centre does not serve this member (its row, its signature) is « not available
 *   to you », apart from « no copy »; a copy whose bytes are gone is said so; a signature Storage did not answer is a
 *   failure to retry, never an absence;
 * - which copies are the dossier's is decided by the sources recorded for this affaire (takeoff_plan_location_sources):
 *   a copy of a piece, an upload to the plan set, or neither (a copy of another affaire's piece), which is not found by
 *   its copy as by its piece; a job of another affaire, a plan that reading did not read, a key foreign to the dossier
 *   or a piece its own read hides (deleted, reserved for deletion) is not found. `source` names a piece only.
 * Copies and their recorded sources are listed by the service after these checks, as the relaunch does; nothing of a copy
 * the member may not read is returned but its existence.
 */

type Context = AuthenticatedTakeoffContext;
type Service = SupabaseClient<Database>;
type FileRow = { id: string; plan_set_id: string; file_name: string; page_count: number | null; metadata: unknown };
type PieceRow = { id: string; file_name: string; document_kind: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const metadataOf = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : {});
/** A dossier copy's own generation; a copy with none (an upload, or made before generations were kept) has none, never a date. */
const generationOf = (file: FileRow | null | undefined) => {
  const generation = metadataOf(file?.metadata).intake_generation;
  return typeof generation === "string" || typeof generation === "number" ? String(generation) : null;
};

function readFailure(error: { code?: string; message: string }, message: string): never {
  throw mapSupabaseError({ ...error, code: error.code ?? "UNKNOWN" }, message);
}

const notInDossier = () => notFound("Ce plan est introuvable dans le dossier de l’affaire.", undefined, "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND");
const retryLater = () => new ApiError({ status: 503, code: "TAKEOFF_ITEM_DETAIL_PLAN_RETRY",
  message: "Le plan n’a pas pu être obtenu pour le moment : réessayez." });

export async function resolveItemDetailPlan(projectId: string, request: ItemDetailPlanRequest): Promise<ItemDetailPlanView> {
  if (request.source && (request.jobId || request.planKey)) {
    throw unprocessableEntity("Une pièce du dossier se nomme seule, sans plan ni lecture.", undefined, "TAKEOFF_ITEM_DETAIL_ADDRESS_INVALID");
  }
  if (request.jobId && !request.planKey) {
    throw unprocessableEntity("Le plan de cette lecture n’est pas indiqué.", undefined, "TAKEOFF_ITEM_DETAIL_ADDRESS_INVALID");
  }
  if (request.jobId && !request.itemId) {
    throw unprocessableEntity("Le poste de cette lecture n’est pas indiqué.", undefined, "TAKEOFF_ITEM_DETAIL_ADDRESS_INVALID");
  }
  const key = (request.source?.documentId ?? request.planKey)?.toLowerCase();
  if (!key) throw unprocessableEntity("Le plan à afficher n’est pas indiqué.", undefined, "TAKEOFF_ITEM_DETAIL_ADDRESS_INVALID");
  const context = await getAuthenticatedTakeoffContext();
  const { project } = await requireAffaireAccess(projectId, "read");
  if (request.jobId) return readingPlan(context, project.id, request.jobId.toLowerCase(), key, request.itemId!.toLowerCase());
  return dossierPlan(context, project.id, { key, pieceOnly: request.source !== null, generation: request.source?.generation ?? null });
}

async function readingPlan(context: Context, projectId: string, jobId: string, key: string, itemId: string): Promise<ItemDetailPlanView> {
  const { data: job, error } = await context.supabase.from("takeoff_jobs")
    .select("id, plan_set_id, estimate_version_id, status, completed_at, preparation_snapshot")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("id", jobId).maybeSingle();
  if (error) readFailure(error, "Impossible de lire cette lecture du plan.");
  if (!job) throw notFound("Cette lecture est introuvable sur cette affaire.", undefined, "TAKEOFF_ITEM_DETAIL_READING_NOT_FOUND");
  const planSetId = job.plan_set_id?.toLowerCase() ?? null;
  let snapshot: ReturnType<typeof parsePreparationSnapshot> = null;
  try {
    snapshot = parsePreparationSnapshot(job.preparation_snapshot);
  } catch {
    snapshot = null;
  }
  const sealed = planSetId ? (snapshot?.preparation.sources ?? []).filter((source) => source.kind === "plan" && source.active
    && source.confirmed && source.plan_set_id?.toLowerCase() === planSetId) : [];
  const service = createServiceRoleClient();
  const pieces = planSetId && sealed.length
    ? await recordedPlanPieces(service, context.tenantId, planSetId, sealed.map((source) => source.document_id))
    : new Map<string, string>();
  const logical = (id: string) => pieces.get(id.toLowerCase()) ?? id.toLowerCase();
  const matching = sealed.filter((source) => source.document_id.toLowerCase() === key || logical(source.document_id) === key);
  if (matching.length === 0) throw notFound("Ce plan n’a pas été lu par cette analyse.", undefined, "TAKEOFF_ITEM_DETAIL_PLAN_NOT_FOUND");
  const source = matching[0]!;
  const fileId = source.document_id.toLowerCase();
  // A reading of this item: that analysis answered it on this plan (its current answer, or an earlier one an old bookmark
  // names), as the member reads the answers. A job that read the plan for other items only is not this item's reading.
  const planLogicalId = logical(source.document_id);
  const { data: answered, error: answerError } = UUID.test(planLogicalId) ? await context.supabase.from("takeoff_item_answers")
    .select("id, searched_pages, unreadable_pages").eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("job_id", jobId)
    .eq("item_id", itemId).eq("plan_logical_id", planLogicalId).limit(1) : { data: [], error: null };
  if (answerError) readFailure(answerError, "Impossible de lire les réponses de cette lecture.");
  if (!answered?.length) {
    throw notFound("Cette lecture n’a pas lu ce poste sur ce plan.", undefined, "TAKEOFF_ITEM_DETAIL_READING_NOT_FOUND");
  }

  // The one rule of the attested bytes' route (with the generation of the copy as the member reads it), then whether the
  // copy's row still exists, to tell a copy the plan centre hides from this member from a copy gone.
  // The job's row read above, with its preparation, is the one the check reads: not read again.
  const [attested, { data: copy, error: copyError }] = await Promise.all([
    checkAttestedTakeoffPlan(context.supabase, context.tenantId, jobId, source.document_id, job),
    service.from("plan_files").select("id").eq("tenant_id", context.tenantId).eq("id", fileId).maybeSingle(),
  ]);
  if (copyError) readFailure(copyError, "Impossible de lire le plan de cette lecture.");
  const document: ItemDetailPlanView["document"] = matching.length > 1 ? { kind: "unavailable", reason: "several_copies" }
    : attested.ok ? { kind: "attested", href: `/api/takeoff/jobs/${encodeURIComponent(jobId)}/vector-plans/${encodeURIComponent(fileId)}` }
      : { kind: "unavailable", reason: attested.reason === "copy_unreadable" && copy ? "not_available_to_you" : "original_unavailable" };
  const areas = document.kind === "attested"
    ? areasForPlan([...(snapshot?.preparation.scope.plan_areas ?? []), ...(snapshot?.review_plan_areas ?? [])],
      source.document_id, source.content_hash?.toLowerCase() ?? null) : [];
  return {
    plan: {
      key: logical(source.document_id),
      name: source.document_name,
      planFileId: fileId,
      generation: attested.ok && pieces.has(fileId) ? attested.generation : null,
      contentSha256: source.content_hash?.toLowerCase() ?? null,
      pageCount: source.page_count,
      pagesRead: [...source.pages].sort((left, right) => left - right),
      ...(areas.length > 0 && { planAreas: areas }),
    },
    // The answer that job gave for the item on that plan, proven above, with the pages it covered: its marks' scope (an
    // earlier reading shows its own marks, read only).
    reading: { jobId, status: job.status, finishedAt: job.completed_at, answer: { answerId: answered[0]!.id,
      scopePages: [...new Set([...(answered[0]!.searched_pages ?? []), ...(answered[0]!.unreadable_pages ?? [])])]
        .sort((left, right) => left - right) } },
    document,
  };
}

/** A piece of the dossier as its own read shows it to the member: uploaded, neither deleted nor reserved for deletion. */
async function readablePiece(context: Context, projectId: string, id: string): Promise<PieceRow | null> {
  if (!UUID.test(id)) return null;
  const { data, error } = await context.supabase.from("affaire_intake_documents").select("id, file_name, document_kind")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("id", id).eq("upload_status", "uploaded")
    .is("deleted_at", null).is("deletion_token", null).maybeSingle();
  if (error) readFailure(error, "Impossible de lire le dossier de l’affaire.");
  return data && data.document_kind === "plans" ? data as PieceRow : null;
}

async function affaireCopies(service: Service, context: Context, projectId: string) {
  const { data: sets, error: setsError } = await service.from("plan_sets").select("id")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId);
  if (setsError) readFailure(setsError, "Impossible de lire les plans de l’affaire.");
  const setIds = (sets ?? []).map((set) => set.id.toLowerCase());
  const files = setIds.length ? await readAllRows(() => service.from("plan_files")
    .select("id, plan_set_id, file_name, page_count, metadata", { count: "exact" })
    .eq("tenant_id", context.tenantId).in("plan_set_id", setIds)) : { data: [], error: null };
  if (files.error) readFailure(files.error, "Impossible de lire les plans de l’affaire.");
  const rows = ((files.data ?? []) as FileRow[]).map((row) => ({ ...row, id: row.id.toLowerCase(), plan_set_id: row.plan_set_id.toLowerCase() }));
  // The source recorded for each copy in this affaire: its piece, itself (an upload), or nothing (another affaire's piece).
  const recorded = await recordedCopySources(service, context.tenantId, projectId, rows.map((row) => row.id));
  const pieces = new Map<string, string>();
  const uploads = new Set<string>();
  for (const row of rows) {
    const source = recorded.get(row.id);
    const intake = metadataOf(row.metadata).source === "affaire-intake";
    if (source?.kind === "intake_document" && intake) pieces.set(row.id, source.id);
    else if (source?.kind === "plan_file" && source.id === row.id && !intake) uploads.add(row.id);
  }
  return { rows: rows.filter((row) => pieces.has(row.id) || uploads.has(row.id)), pieces };
}

const unavailable = (key: string, name: string, reason: Extract<ItemDetailPlanView["document"], { kind: "unavailable" }>["reason"],
  ): ItemDetailPlanView => ({
  plan: { key, name, planFileId: null, generation: null, contentSha256: null, pageCount: null, pagesRead: [] },
  reading: null,
  document: { kind: "unavailable", reason },
});

async function dossierPlan(context: Context, projectId: string, input: { key: string; pieceOnly: boolean; generation: string | null },
  ): Promise<ItemDetailPlanView> {
  const service = createServiceRoleClient();
  const { rows, pieces } = await affaireCopies(service, context, projectId);
  const named = input.pieceOnly ? undefined : rows.find((row) => row.id === input.key);
  // A copy named is read as its plan: its piece and every copy of it, or itself for a copy uploaded to the plan set.
  const pieceId = named ? pieces.get(named.id) ?? null : input.key;
  let planKey: string;
  let planName: string;
  let copies: FileRow[];
  if (pieceId) {
    const piece = await readablePiece(context, projectId, pieceId);
    if (!piece) throw notInDossier();
    planKey = piece.id.toLowerCase();
    planName = piece.file_name;
    copies = rows.filter((row) => pieces.get(row.id) === planKey);
  } else {
    // An upload names nothing of the dossier: only the member who may read the copy learns of it.
    const { data, error } = await context.supabase.from("plan_files").select("id").eq("tenant_id", context.tenantId)
      .eq("id", named!.id).maybeSingle();
    if (error) readFailure(error, "Impossible de lire les plans de l’affaire.");
    if (!data) throw notInDossier();
    planKey = named!.id;
    planName = getPlanFileDisplayName({ file_name: named!.file_name, metadata: metadataOf(named!.metadata) });
    copies = [named!];
  }
  if (copies.length === 0) return unavailable(planKey, planName, "no_current_copy");

  // The plan-location reader decides, for the member, whether a copy is its piece's current one (lot 3).
  const current: FileRow[] = [];
  let known = 0;
  for (const copy of copies) {
    const { data, error } = await context.supabase.rpc("read_takeoff_plan_location_source",
      { p_project_id: projectId, p_plan_file_id: copy.id });
    if (error) readFailure(error, "Impossible de lire les plans de l’affaire.");
    const row = ((data ?? []) as Array<{ current_copy: boolean | null }>)[0];
    if (row) known += 1;
    if (row?.current_copy === true) current.push(copy);
  }
  if (known === 0) return unavailable(planKey, planName, "not_available_to_you");
  if (current.length === 0) return unavailable(planKey, planName, "no_current_copy");
  if (current.length > 1) return unavailable(planKey, planName, "several_copies");
  const shown = current[0]!;

  // The plan centre's own read (its row, under the member's session), then its signature for this member at this request.
  let file: { file_path: string; file_name: string };
  try {
    file = (await getPlanFileDetail({ setId: shown.plan_set_id, fileId: shown.id })).plan_file;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
      return unavailable(planKey, planName, "not_available_to_you");
    }
    throw error;
  }
  // Compared once the member may read the copy: a hidden copy tells nothing of its generation.
  if (input.generation !== null && generationOf(shown) !== input.generation) return unavailable(planKey, planName, "generation_replaced");
  const signed = await signForMember(context, service, file);
  if ("reason" in signed) return unavailable(planKey, planName, signed.reason);
  const url = signed.url;
  const confirmed = await confirmedCopy(service, context, projectId, shown);
  return {
    plan: { key: planKey, name: planName, planFileId: shown.id, generation: pieces.has(shown.id) ? generationOf(shown) : null,
      contentSha256: confirmed?.digest ?? null, pageCount: confirmed ? confirmed.pageCount : shown.page_count, pagesRead: [],
      ...(confirmed?.areas.length && { planAreas: confirmed.areas }) },
    reading: null,
    document: { kind: "dossier", planSetId: shown.plan_set_id, planFileId: shown.id, url },
  };
}

const confirmedSnapshotSchema = z.object({ preparation: z.object({ sources: z.array(z.unknown()),
  scope: z.object({ plan_areas: z.unknown().optional() }).optional() }) });
/** A page count as the database writer accepts one (private.takeoff_item_answer_is_number(…, 1, 100000, true)). */
const boundPageCount = z.number().int().min(1).max(100000);
const confirmedPlanSourceSchema = z.object({ kind: z.literal("plan"), active: z.literal(true), confirmed: z.literal(true),
  document_id: z.string(), plan_set_id: z.string(), content_hash: z.string().regex(/^[0-9a-f]{64}$/i),
  page_count: z.unknown().optional(), sealed_page_count: z.unknown().optional() });
const launchManifestSchema = z.object({ plans: z.array(z.unknown()) });
const manifestPlanSchema = z.object({ plan_file_id: z.string(), content_sha256: z.string(), page_count: boundPageCount });

/**
 * The dossier's copy shown as the affaire's current confirmed takeoff preparation gives it (a plan source, active and
 * confirmed, naming this copy in its plan set), or null: the copy a tracé may be laid on when no reading answered on the
 * plan, under the database writer's own rule (private.takeoff_plan_trace_confirmed_copy, which checks the copy's affaire,
 * its recorded piece and its generation as this module names them). Its digest, and its last page in the writer's order:
 * the confirmed source's count, else the one its confirmation counted on these bytes (`sealed_page_count`), else the
 * largest a launch of the affaire sealed for these bytes, else the copy's row's;
 * null when none is known, a plan the writer refuses at every page until it is confirmed again. Read by the service once
 * the member may read the copy: nothing else of the preparation is returned.
 */
async function confirmedCopy(service: Service, context: Context, projectId: string, copy: FileRow):
  Promise<{ digest: string; pageCount: number | null; areas: TakeoffPlanArea[] } | null> {
  const { data, error } = await service.from("takeoff_preparations").select("confirmed_snapshot")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).maybeSingle();
  if (error) readFailure(error, "Impossible de lire la préparation du métré de l’affaire.");
  const snapshot = confirmedSnapshotSchema.safeParse(data?.confirmed_snapshot);
  if (!snapshot.success) return null;
  for (const entry of snapshot.data.preparation.sources) {
    const source = confirmedPlanSourceSchema.safeParse(entry);
    if (!source.success || source.data.document_id.toLowerCase() !== copy.id
      || source.data.plan_set_id.toLowerCase() !== copy.plan_set_id) continue;
    const digest = source.data.content_hash.toLowerCase();
    const parsedAreas = takeoffPlanAreasSchema.safeParse(snapshot.data.preparation.scope?.plan_areas);
    const areas = areasForPlan(parsedAreas.data, source.data.document_id, digest);
    for (const count of [source.data.page_count, source.data.sealed_page_count]) {
      const recorded = boundPageCount.safeParse(count);
      if (recorded.success) return { digest, pageCount: recorded.data, areas };
    }
    const launched = await launchedPageCount(service, context, projectId, copy.id, digest);
    const row = boundPageCount.safeParse(copy.page_count);
    return { digest, pageCount: launched ?? (row.success ? row.data : null), areas };
  }
  return null;
}

/** The largest page count a launch of the affaire sealed for this copy's bytes, or null. */
async function launchedPageCount(service: Service, context: Context, projectId: string, copyId: string, digest: string) {
  const { data, error } = await service.from("takeoff_launch_requests").select("manifest")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId);
  if (error) readFailure(error, "Impossible de lire les lancements du métré de l’affaire.");
  let largest: number | null = null;
  for (const row of data ?? []) {
    const manifest = launchManifestSchema.safeParse(row.manifest);
    for (const entry of manifest.success ? manifest.data.plans : []) {
      const plan = manifestPlanSchema.safeParse(entry);
      if (plan.success && plan.data.plan_file_id.toLowerCase() === copyId && plan.data.content_sha256 === digest) {
        largest = Math.max(largest ?? 0, plan.data.page_count);
      }
    }
  }
  return largest;
}

/**
 * The plan centre's signature of a copy for this member. A denial, or an answer shaped as a missing object, is decided by
 * whether the object exists (the service's view): an existing object the member's session cannot sign is not available
 * to them, a missing one is said missing; Storage that did not answer is a failure to retry, never an absence.
 */
async function signForMember(context: Context, service: Service, file: { file_path: string; file_name: string },
  ): Promise<{ url: string } | { reason: "not_available_to_you" | "copy_missing" }> {
  const { data, error } = await createPlanFileDownloadUrl(context.supabase, file);
  if (!error && data?.signedUrl) return { url: await browserStorageUrl(data.signedUrl) };
  const status = getStorageErrorStatus(error);
  if (status === null || status >= 500) throw retryLater();
  const { error: infoError } = await service.storage.from(PLAN_FILES_BUCKET).info(file.file_path);
  if (!infoError) return { reason: "not_available_to_you" };
  if (isMissingStorageObjectError(infoError)) return { reason: "copy_missing" };
  throw retryLater();
}
