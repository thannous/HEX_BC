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
import { pipeTraceScaleUsable } from "@/lib/takeoff/pipe-trace-scale";
import { parsePreparationSnapshot } from "@/lib/takeoff/preparation-source-loader";
import { assertTakeoffOperatorActionRole, parseWithSchema } from "@/lib/takeoff/server-helpers";
import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { extractVectorPage, VectorExtractionError } from "@/lib/takeoff/vectors/extraction";
import { pointsToGeometryMetres } from "@/lib/takeoff/vectors/geometry";
import { VectorPageRecordSchema, type VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { readAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import { preparationCalibration } from "@/lib/takeoff/vectors/worker-server";
import {
  correspondenceMetres, previewUserCorrespondence, USER_CORRESPONDENCE_LIMITS, type UserCorrespondencePreview,
} from "@/lib/takeoff/vectors/user-correspondence";
import {
  DISMISSED_PEN,
  userCorrespondenceCommandSchema,
  userCorrespondenceRowSchema,
  type UserCorrespondenceAnswer,
  type UserCorrespondenceRow,
} from "@/lib/takeoff/vectors/user-correspondence-contracts";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";

// « Cette couleur est l’EF » on one page of a plan file, said on a job's vector reading of it (user-correspondence.ts):
// it holds for every reading of that plan page, and a later reading of the file reads the page with it. Every command
// reads the page's exact bytes again (the plan the job attested), extracts the page and reads it with the plan page's
// kept correspondences: the length shown and the length kept are the server's, never the client's. Only a takeoff operator
// of the affaire previews, keeps or withdraws; the database checks the same role, company and page again under lock
// (save_takeoff_vector_correspondence). Any reader of the job lists the plan page's correspondences, through RLS.
// Limits: a page whose scale is zoned (several printed views) or not verified for lengths is refused, as the hand
// measures' « Suivre un trait » refuses it; the correspondence never changes the job's stored reading nor its lines.

const jobIdSchema = z.uuid();
const pageIdSchema = z.uuid();

const conflict = (jobId: string, message: string) =>
  new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, jobId, message, retryable: false });
const missing = (jobId: string) =>
  new TakeoffError({ status: 404, code: TakeoffErrorCode.NOT_FOUND, jobId, message: "Page du métré introuvable.", retryable: false });

const SENTENCES = {
  job: "Ce métré ne permet pas d’associer une couleur à un réseau : sa lecture n’est pas terminée ou il ne lit pas de jeu de plans.",
  scale: "L’échelle de cette page est à vérifier avant d’y mesurer une couleur : posez-la ou tracez la longueur à la main.",
  unreadable: "Les traits de cette page ne se lisent pas : tracez la longueur à la main.",
  changed: "La longueur a changé depuis l’aperçu : vérifiez-la de nouveau avant de la retenir.",
  taken: "Cette couleur est déjà associée à un autre réseau sur cette page : retirez d’abord cette association.",
  dismissed: "Un membre a choisi de ne pas compter cette couleur : vérifiez-la de nouveau avant de la retenir.",
  limit: `Cette page porte déjà ${USER_CORRESPONDENCE_LIMITS.perPage.toLocaleString("fr-FR")} couleurs associées : retirez-en une avant d’en ajouter.`,
  refused: "Seul un ingénieur de l’affaire ou un administrateur associe une couleur, sur une page à l’échelle vérifiée d’un métré terminé.",
  withdrawn: "Cette association n’est plus sur la page. Rechargez le plan.",
  withdrawRefused: "Seul un ingénieur de l’affaire ou un administrateur retire une couleur associée, sur un métré terminé.",
} as const;

type CorrespondenceDbRow = { id: string; group_id: string; network: string; created_by: string; created_at: string };

function rowView(row: CorrespondenceDbRow, userId: string): UserCorrespondenceRow {
  return userCorrespondenceRowSchema.parse({ id: row.id, group_id: row.group_id, network: row.network, created_at: row.created_at,
    mine: row.created_by === userId });
}

/** The kept rows of the plan page this reading's page reads, whichever reading they were said on. */
async function keptRows(context: AuthenticatedTakeoffContext, page: { plan_file_id: string; source_page: number }): Promise<CorrespondenceDbRow[]> {
  const { data, error } = await context.supabase
    .from("takeoff_vector_correspondences")
    .select("id,group_id,network,created_by,created_at")
    .eq("tenant_id", context.tenantId)
    .eq("plan_file_id", page.plan_file_id)
    .eq("source_page", page.source_page)
    .is("removed_at", null)
    .order("created_at", { ascending: true })
    .limit(USER_CORRESPONDENCE_LIMITS.perPage);
  if (error) throw mapSupabaseError(error, "Impossible de lire les couleurs associées de la page.");
  return (data ?? []) as CorrespondenceDbRow[];
}

/** The pens of that page a member said to be no pipe: read as such, they are in no length; never listed here. */
async function dismissedPens(context: AuthenticatedTakeoffContext, page: { plan_file_id: string; source_page: number }): Promise<Array<{ id: string; group_id: string }>> {
  const { data, error } = await context.supabase.from("takeoff_vector_dismissals").select("id,group_id")
    .eq("tenant_id", context.tenantId).eq("plan_file_id", page.plan_file_id).eq("source_page", page.source_page)
    .is("removed_at", null).order("created_at", { ascending: true }).limit(USER_CORRESPONDENCE_LIMITS.perPage);
  // A database without this word yet has none to read.
  if (error && !["42P01", "PGRST205"].includes(error.code)) throw mapSupabaseError(error, "Impossible de lire les couleurs associées de la page.");
  return data ?? [];
}

async function readPageRow(context: AuthenticatedTakeoffContext, jobId: string, pageId: string) {
  const { data, error } = await context.supabase
    .from("takeoff_vector_pages")
    .select("id,plan_file_id,source_page,reading")
    .eq("tenant_id", context.tenantId)
    .eq("job_id", jobId)
    .eq("id", pageId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire la page du métré.");
  if (!data) throw missing(jobId);
  return data;
}

/** The denominator a length on this page is measured at, or null when the page's scale does not serve a length. */
function lengthDenominator(scale: VectorPageRecord["scale"]) {
  if (scale.status === "zoned" || !scale.denominator || !pipeTraceScaleUsable(scale)) return null;
  return scale.denominator;
}

/** The job's confirmed preparation, for the page's calibration as the worker read it. */
async function readPreparation(context: AuthenticatedTakeoffContext, jobId: string) {
  const { data, error } = await context.supabase
    .from("takeoff_jobs")
    .select("preparation_snapshot")
    .eq("tenant_id", context.tenantId)
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire la préparation du métré.");
  // A snapshot that no longer parses reads the page from its own cartouche, as a job without preparation does.
  try {
    return parsePreparationSnapshot(data?.preparation_snapshot) ?? undefined;
  } catch {
    return undefined;
  }
}

/** The page as a command needs it: the job's own, its scale for lengths, its exact bytes extracted, its kept pens. */
async function loadPage(context: AuthenticatedTakeoffContext, jobId: string, pageId: string) {
  const job = await getTakeoffJobDetailByIdOrThrow({ supabase: context.supabase, tenantId: context.tenantId, jobId });
  if (job.status !== "completed" || job.level !== "C" || !job.plan_set_id) throw conflict(jobId, SENTENCES.job);
  const [page, preparation] = await Promise.all([readPageRow(context, jobId, pageId), readPreparation(context, jobId)]);
  const record = VectorPageRecordSchema.safeParse(page.reading);
  if (!page.plan_file_id || !record.success) throw missing(jobId);
  const planPage = { plan_file_id: page.plan_file_id, source_page: page.source_page };
  const [kept, dismissed] = await Promise.all([keptRows(context, planPage), dismissedPens(context, planPage)]);
  const denominator = lengthDenominator(record.data.scale);
  if (denominator === null) throw conflict(jobId, SENTENCES.scale);
  const bytes = await readAttestedTakeoffPlan(jobId, page.plan_file_id);
  let extraction: Awaited<ReturnType<typeof extractVectorPage>>;
  try {
    extraction = await extractVectorPage(new Uint8Array(bytes), page.source_page);
  } catch (error) {
    if (error instanceof VectorExtractionError) throw conflict(jobId, SENTENCES.unreadable);
    throw error;
  }
  // A plan set's document is its plan file: the calibration the worker read the page with (same scale, same zones).
  const calibration = preparationCalibration(preparation, page.plan_file_id, page.source_page);
  const stored = new Map(record.data.groups.map((group) => [group.id, group.class]));
  return { page, record: record.data, denominator, extraction, kept, dismissed, calibration, stored };
}

type LoadedPage = Awaited<ReturnType<typeof loadPage>>;

/** What members said of the page's pens, by group, as the reading takes it (a row of an unknown network is left out). */
function keptMap({ kept, dismissed }: LoadedPage) {
  return new Map<string, VectorClass>([...dismissed.map((row) => [row.group_id, "autre"] as const),
    ...kept.map((row) => [row.group_id, row.network as NetworkCode] as const)]);
}

/** Every run the preview's length counts, in page metres at the page's scale, for the scale's own check of what they cross. */
function runsInMetres(loaded: LoadedPage, preview: UserCorrespondencePreview) {
  return preview.runs_pt.map((run) => run.map((value) => pointsToGeometryMetres(value, loaded.denominator)) as
    [number, number, number, number]);
}

function measured(jobId: string, loaded: LoadedPage, network: NetworkCode,
  target: Parameters<typeof previewUserCorrespondence>[1]["target"]) {
  const preview = previewUserCorrespondence(loaded.extraction, { kept: keptMap(loaded), network, target,
    calibration: loaded.calibration, stored: loaded.stored });
  if (preview.kind === "refused") return preview;
  // A calibration contradicted somewhere the runs cross keeps the length from being shown as measured.
  if (!pipeTraceScaleUsable(loaded.record.scale, runsInMetres(loaded, preview))) throw conflict(jobId, SENTENCES.scale);
  return {
    ...preview,
    length_m: correspondenceMetres(preview.network_pt, loaded.denominator),
    added_m: correspondenceMetres(preview.added_pt, loaded.denominator),
    background_m: correspondenceMetres(preview.background_pt, loaded.denominator),
  };
}

export async function readUserCorrespondences(rawJobId: string, rawPageId: string) {
  const jobId = parseWithSchema(jobIdSchema, rawJobId, "Identifiant du métré invalide.").toLowerCase();
  const pageId = parseWithSchema(pageIdSchema, rawPageId, "Identifiant de page invalide.").toLowerCase();
  const context = await getAuthenticatedTakeoffContext();
  await getTakeoffJobDetailByIdOrThrow({ supabase: context.supabase, tenantId: context.tenantId, jobId });
  const page = await readPageRow(context, jobId, pageId);
  const rows = page.plan_file_id ? await keptRows(context, { plan_file_id: page.plan_file_id, source_page: page.source_page }) : [];
  return { correspondences: rows.map((row) => rowView(row, context.userId)) };
}

export async function runUserCorrespondenceCommand(rawJobId: string, rawPageId: string, input: unknown): Promise<UserCorrespondenceAnswer> {
  const jobId = parseWithSchema(jobIdSchema, rawJobId, "Identifiant du métré invalide.").toLowerCase();
  const pageId = parseWithSchema(pageIdSchema, rawPageId, "Identifiant de page invalide.").toLowerCase();
  const command = parseWithSchema(userCorrespondenceCommandSchema, input, "Choisissez un trait du plan et un réseau.");
  const context = await getAuthenticatedTakeoffContext();
  assertTakeoffOperatorActionRole(context.tenantRole);
  const service = createServiceRoleClient();
  const target = { p_tenant: context.tenantId, p_job: jobId, p_page: pageId, p_actor: context.userId };

  if (command.action === "remove") {
    await getTakeoffJobDetailByIdOrThrow({ supabase: context.supabase, tenantId: context.tenantId, jobId });
    const { data, error } = await service.rpc("remove_takeoff_vector_correspondence", { ...target, p_id: command.id });
    if (error?.message === "TAKEOFF_VECTOR_CORRESPONDENCE_REFUSED") throw conflict(jobId, SENTENCES.withdrawRefused);
    if (error) throw mapSupabaseError(error, "Impossible de retirer l’association.");
    if (!data) throw conflict(jobId, SENTENCES.withdrawn);
    return { action: "removed", id: command.id };
  }

  const loaded = await loadPage(context, jobId, pageId);
  const isDismissed = (group: string) => loaded.dismissed.some((row) => row.group_id === group);
  if (command.action === "preview") {
    const hasPoint = command.point !== undefined, hasGroup = command.group_id !== undefined;
    if (hasPoint === hasGroup) throw conflict(jobId, "Touchez un trait du plan, ou choisissez une couleur déjà associée.");
    const result = measured(jobId, loaded, command.network, command.point
      ? { point: { x: command.point.x * loaded.extraction.width, y: command.point.y * loaded.extraction.height },
        tolerancePt: command.tolerance_pt ?? 4 }
      : { groupId: command.group_id! });
    if (result.kind === "refused") return { action: "refused", message: result.message };
    const keptRow = loaded.kept.find((row) => row.group_id === result.pen.group_id && row.network === command.network);
    return {
      action: "preview", pen: result.pen, network: command.network, previous: isDismissed(result.pen.group_id) ? DISMISSED_PEN : result.previous, length_m: result.length_m,
      added_m: result.added_m, ...(result.background_m > 0 && { background_m: result.background_m }), scale_denominator: loaded.denominator, segments: result.segments, segments_cut: result.segments_cut,
      page_size_pt: result.page_size_pt,
      kept: keptRow ? rowView(keptRow, context.userId) : null,
    };
  }

  // Save: the same pen read again; what the member saw must still be the page's, another's « pas du tuyau » and the length.
  if (isDismissed(command.group_id) && !command.dismissed) throw conflict(jobId, SENTENCES.dismissed);
  const result = measured(jobId, loaded, command.network, { groupId: command.group_id });
  if (result.kind === "refused") throw conflict(jobId, result.message);
  if (Math.abs(result.length_m - command.expected_length_m) >= 0.005) throw conflict(jobId, SENTENCES.changed);
  const { data, error } = await service.rpc("save_takeoff_vector_correspondence", {
    ...target, p_group: command.group_id, p_network: command.network, p_kept: [...loaded.kept, ...loaded.dismissed].map((row) => row.id),
  });
  // Another member kept or withdrew a pen of the page since it was read: the length shown is no longer the page's.
  if (error?.message === "TAKEOFF_VECTOR_CORRESPONDENCE_CHANGED") throw conflict(jobId, SENTENCES.changed);
  if (error?.message === "TAKEOFF_VECTOR_CORRESPONDENCE_TAKEN") throw conflict(jobId, SENTENCES.taken);
  if (error?.message === "TAKEOFF_VECTOR_CORRESPONDENCE_LIMIT") throw conflict(jobId, SENTENCES.limit);
  if (error) throw mapSupabaseError(error, "Impossible d’enregistrer l’association.");
  if (!data) throw conflict(jobId, SENTENCES.refused);
  const saved = z.object({ id: z.uuid(), group_id: z.string(), network: z.string(), created_by: z.uuid(), created_at: z.string() })
    .safeParse(data);
  if (!saved.success) throw conflict(jobId, SENTENCES.refused);
  return { action: "saved", correspondence: rowView(saved.data, context.userId), length_m: result.length_m };
}
