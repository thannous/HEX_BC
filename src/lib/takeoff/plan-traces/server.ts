import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { badRequest, conflict, forbidden, notFound, unprocessableEntity } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import {
  PLAN_TRACE_EDIT_REFUSALS,
  planTraceCommandSchema,
  planTraceEditRefusal,
  planTraceEditResultSchema,
  type PlanTraceCommand,
  type PlanTraceEditRefusal,
  type PlanTraceEditResult,
  type PlanTraceReadOnlyReason,
  type PlanTracesPageView,
  type PlanTracesView,
} from "@/lib/takeoff/plan-traces/api-contracts";
import { planTraceHandScaleSchema, planTracePageSchema, planTracePointSchema } from "@/lib/takeoff/plan-traces/contracts";
import { PLAN_TRACE_SCALE_REFUSALS } from "@/lib/takeoff/plan-traces/scale";
import { checkTraceOverlaps, overlapCheckTooLarge, type OverlapAdd, type OverlapTrace, type TraceOverlapCheck }
  from "@/lib/takeoff/plan-traces/trace-overlap";
import { planTraceValue, sumPlanTraceValues, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import { VectorPageRecordSchema, type VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import type { Database, Json } from "@/types/database";

/**
 * The tracés laid by hand on a plan for a poste, with the member's session: the database checks the affaire's
 * read rule, or its operator rule, the copy, the revision and the limits under its locks (public.read_takeoff_plan_traces,
 * public.edit_takeoff_plan_traces). The server derives every value here, at each read, from the points, the registered
 * page's size and the scale the page allows (values.ts): a value is never taken from the client and never stored.
 *
 * This data is the estimator's own measure: it never reaches the plan reader nor any model prompt.
 */

type Client = SupabaseClient<Database>;
type PageScale = VectorPageRecord["scale"];

const READ_FAILURE = "Impossible de lire les tracés du plan.";
const EDIT_FAILURE = "Impossible d’enregistrer les tracés du plan.";
const NOT_READABLE = "Les tracés de ce plan ne sont pas lisibles dans cette affaire.";

const clientOf = (access: AffaireAccess) => access.context.supabase as unknown as Client;

/**
 * The operator rule of the database's command (private.can_access_takeoff_scope with write: an administrator of the
 * tenant, or the engineer who owns the affaire, never on an archived affaire), for what the screen offers; the command
 * checks it again under its locks.
 */
function readOnlyReason(access: AffaireAccess): PlanTraceReadOnlyReason | null {
  const { context, project } = access;
  if (project.is_archived) return "archived";
  return context.tenantRole === "admin" || (context.tenantRole === "engineer" && project.user_id === context.userId)
    ? null : "forbidden";
}

// What the database's reader gives.
const number = z.number().finite();
const storedPageSchema = z.object({
  page: z.number().int().min(1),
  revision: z.number().int().min(1),
  geometry: planTracePageSchema.shape.geometry,
  plan_file_id: z.string().uuid(),
  plan_generation: z.string().nullable(),
  hand_scale: z.object({ from: planTracePointSchema, to: planTracePointSchema, length: number, unit: z.enum(["m", "cm", "mm"]),
    set_by: z.string().uuid(), set_at: z.string() }).nullable(),
  traces: z.array(z.object({ id: z.string().uuid(), item_id: z.string().uuid(), kind: z.enum(["length", "surface"]),
    origin: z.enum(["hand", "drawing"]), points: z.array(planTracePointSchema), created_by: z.string().uuid(),
    created_at: z.string() })),
});
const storedSchema = z.object({
  plan_logical_id: z.string().uuid(),
  plan_content_sha256: z.string(),
  sent_item_ids: z.array(z.string().uuid()),
  pages: z.array(storedPageSchema),
});
type StoredPage = z.infer<typeof storedPageSchema>;

/** Two sizes of one page, to a thousandth (the counted marks' rule, count-marks-view.ts sameCountPage). */
const close = (a: number, b: number) => Math.abs(a - b) <= 0.001 * Math.max(a, b);

type VectorPageRow = { id: string; job_id: string; plan_file_id: string | null; source_page: number;
  calibration_check_head: string | null; rotate: unknown; size: unknown; scale: unknown };
type JobRow = { id: string; plan_set_id: string | null; status: string; created_at: string; sources: unknown };
/** A source of a takeoff's confirmed preparation, the fields that tell which bytes it sealed (preparation.ts). */
const sealedSourceSchema = z.object({ document_id: z.string(), kind: z.string(), active: z.boolean(), confirmed: z.boolean(),
  plan_set_id: z.string().nullable().optional(), content_hash: z.string().nullable().optional() });

/** The plans a takeoff sealed, as attested-plan-source.ts's sealedTakeoffPlanSources keeps them: active, confirmed, of its set. */
function sealedPlans(job: JobRow) {
  if (!Array.isArray(job.sources) || !job.plan_set_id) return [];
  return job.sources.flatMap((entry) => {
    const source = sealedSourceSchema.safeParse(entry);
    return source.success && source.data.kind === "plan" && source.data.active && source.data.confirmed
      && source.data.plan_set_id === job.plan_set_id ? [source.data] : [];
  });
}

/**
 * Each page's own scale: the scale of a vector reading of this affaire for the same copy and original page, only when that
 * reading is shown to describe these very bytes — its takeoff sealed this copy with this digest — and to read the page as
 * it is registered here (its size to a thousandth and its rotation); the latest such reading. Read with the member's
 * session (the vector pages' and the takeoffs' own rules): a reading they may not see gives no scale. No proof, no scale:
 * the hand scale is what remains.
 */
export async function readPageScales(access: AffaireAccess, digest: string, pages: readonly StoredPage[]): Promise<PageScales> {
  const scales = new Map<number, PageScale>();
  const readings = new Map<number, ScaleReading[]>();
  const fingerprints = (): PageScales => ({ scales,
    readings: new Map([...readings].map(([pageNumber, list]) => [pageNumber, scaleReadingsSha256(list)])) });
  const files = [...new Set(pages.map((entry) => entry.plan_file_id.toLowerCase()))];
  if (!files.length) return fingerprints();
  const client = clientOf(access);
  const { context, project } = access;
  const rows = await readAllRowsInChunks(files, (ids) => client.from("takeoff_vector_pages" as never)
    .select("id, job_id, plan_file_id, source_page, calibration_check_head, rotate:reading->rotate, size:reading->size_pt, scale:reading->scale" as never,
      { count: "exact" })
    .eq("tenant_id" as never, context.tenantId as never).in("plan_file_id" as never, ids as never)
    .in("source_page" as never, pages.map((entry) => entry.page) as never));
  if (rows.error) throw mapSupabaseError(rows.error as never, READ_FAILURE);
  const vectorPages = (rows.data ?? []) as unknown as VectorPageRow[];
  if (!vectorPages.length) return fingerprints();
  const jobs = await readAllRowsInChunks([...new Set(vectorPages.map((row) => row.job_id))], (ids) => client.from("takeoff_jobs")
    // Only the sources of the confirmed preparation: the snapshot's other parts are not read.
    .select("id, plan_set_id, status, created_at, sources:preparation_snapshot->preparation->sources", { count: "exact" })
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).in("status", ["completed", "applied"]).in("id", ids));
  if (jobs.error) throw mapSupabaseError(jobs.error as never, READ_FAILURE);
  const sealing = new Map<string, JobRow>();
  for (const job of (jobs.data ?? []) as unknown as JobRow[]) sealing.set(job.id.toLowerCase(), job);
  const latest = new Map<number, { at: string; id: string; scale: PageScale }>();
  for (const row of vectorPages) {
    const entry = pages.find((candidate) => candidate.page === row.source_page
      && candidate.plan_file_id.toLowerCase() === row.plan_file_id?.toLowerCase());
    const job = sealing.get(row.job_id.toLowerCase());
    if (!entry || !job) continue;
    // Every reading of the page's copy by a finished analysis of the affaire is a candidate, kept or not below: the set
    // the database compares again under the affaire's lock (private.takeoff_item_review_traces_seen).
    readings.set(entry.page, [...(readings.get(entry.page) ?? []), { id: row.id.toLowerCase(), head: row.calibration_check_head ?? null }]);
    if (!job.plan_set_id) continue;
    const sameBytes = sealedPlans(job).some((source) => source.document_id.toLowerCase() === entry.plan_file_id.toLowerCase()
      && source.content_hash?.toLowerCase() === digest);
    const size = z.tuple([number, number]).safeParse(row.size);
    const sameSheet = size.success && close(size.data[0], entry.geometry.width) && close(size.data[1], entry.geometry.height)
      && row.rotate === entry.geometry.rotation;
    const scale = VectorPageRecordSchema.shape.scale.safeParse(row.scale);
    if (!sameBytes || !sameSheet || !scale.success) continue;
    const known = latest.get(entry.page);
    if (!known || job.created_at > known.at || (job.created_at === known.at && row.id > known.id)) {
      latest.set(entry.page, { at: job.created_at, id: row.id, scale: scale.data });
    }
  }
  for (const [pageNumber, { scale }] of latest) scales.set(pageNumber, scale);
  return fingerprints();
}

/** Each page's own scale, and the fingerprint of the readings it was chosen among (scaleReadingsSha256). */
export type PageScales = { scales: Map<number, PageScale>; readings: Map<number, string> };

/** A vector reading that may give a page its scale: its vector page and the head of its calibration checks. */
export type ScaleReading = { id: string; head: string | null };

/**
 * The fingerprint of a page's candidate readings, whatever their number: SHA-256 (hex) of the « id:head » pairs, ids in
 * lower case and an absent head empty, sorted by code point and joined by commas. No reading: the SHA-256 of the empty
 * string. private.takeoff_item_review_traces_seen computes the same under the affaire's lock.
 */
export function scaleReadingsSha256(readings: readonly ScaleReading[]) {
  const keys = readings.map(({ id, head }) => `${id.toLowerCase()}:${head ?? ""}`).sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return createHash("sha256").update(keys.join(","), "utf8").digest("hex");
}

/** A page no finished analysis of the affaire has read: the fingerprint of no reading. */
export const EMPTY_SCALE_READINGS_SHA256 = scaleReadingsSha256([]);

/**
 * The designation of postes in the affaire's current list (its latest revision), read with the member's session: the
 * screen names the poste a tracé overlaps (trace-overlap.ts). A poste no longer in the list has none (the screen says
 * « Un autre poste »). This is the reader a « Déjà pris » layer of every poste's tracés would also use.
 */
export async function posteLabels(access: AffaireAccess, itemIds: Iterable<string>) {
  const ids = [...new Set([...itemIds].map((id) => id.toLowerCase()))];
  const labels: Record<string, string> = {};
  if (!ids.length) return labels;
  const client = clientOf(access);
  const { context, project } = access;
  const { data: revisions, error } = await client.from("takeoff_list_revisions").select("id")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).order("revision", { ascending: false }).range(0, 0);
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  const latest = (revisions ?? [])[0] as { id: string } | undefined;
  if (!latest) return labels;
  const entries = await readAllRowsInChunks(ids, (chunk) => client.from("takeoff_list_revision_entries")
    .select("item_id, label", { count: "exact" }).eq("tenant_id", context.tenantId).eq("project_id", project.id)
    .eq("revision_id", latest.id).in("item_id", chunk), { primaryKey: "item_id" });
  if (entries.error) throw mapSupabaseError(entries.error as never, READ_FAILURE);
  for (const entry of (entries.data ?? []) as Array<{ item_id: string; label: string }>) {
    if (entry.label?.trim()) labels[entry.item_id.toLowerCase()] = entry.label.trim();
  }
  return labels;
}

async function memberNames(access: AffaireAccess, people: Iterable<string>) {
  const ids = [...new Set(people)];
  const names: Record<string, string> = {};
  if (!ids.length) return names;
  const { data, error } = await clientOf(access).from("profiles").select("id, full_name").in("id", ids);
  if (error) throw mapSupabaseError(error, "Impossible de lire les auteurs des tracés.");
  for (const profile of data ?? []) if (profile.full_name?.trim()) names[profile.id] = profile.full_name.trim();
  return names;
}

/** A page's view: its tracés each with its value, derived here from the registered size and the scale the page allows. */
export function pageView(stored: StoredPage, scale: PageScale | null, readingsSha256?: string): PlanTracesPageView {
  const size = { width: stored.geometry.width, height: stored.geometry.height };
  const hand = stored.hand_scale ? planTraceHandScaleSchema.parse({ from: stored.hand_scale.from, to: stored.hand_scale.to,
    length: stored.hand_scale.length, unit: stored.hand_scale.unit }) : null;
  return {
    page: stored.page,
    revision: stored.revision,
    planFileId: stored.plan_file_id,
    planGeneration: stored.plan_generation,
    geometry: stored.geometry,
    size,
    scale,
    handScale: hand && stored.hand_scale ? { ...hand, setBy: stored.hand_scale.set_by, setAt: stored.hand_scale.set_at } : null,
    ...(readingsSha256 ? { readingsSha256 } : {}),
    traces: stored.traces.map((trace) => ({
      id: trace.id,
      itemId: trace.item_id,
      kind: trace.kind,
      origin: trace.origin,
      points: trace.points,
      createdBy: trace.created_by,
      createdAt: trace.created_at,
      // Never null: a length or a surface always has a value or the sentence of its refusal.
      value: planTraceValue({ kind: trace.kind, points: trace.points }, { scale, hand, size }) as PlanTraceValue,
    })),
  };
}

/** Per poste, the sum of its lengths and that of its surfaces over every page of the copy. */
export function postTotals(pages: readonly PlanTracesPageView[]): PlanTracesView["totals"] {
  const byItem = new Map<string, { length: PlanTraceValue[]; surface: PlanTraceValue[] }>();
  for (const trace of pages.flatMap((entry) => entry.traces)) {
    const values = byItem.get(trace.itemId) ?? { length: [], surface: [] };
    values[trace.kind].push(trace.value);
    byItem.set(trace.itemId, values);
  }
  return [...byItem].sort(([left], [right]) => left.localeCompare(right)).map(([itemId, values]) => ({
    itemId,
    length: values.length.length ? sumPlanTraceValues(values.length) : null,
    surface: values.surface.length ? sumPlanTraceValues(values.surface) : null,
  }));
}

/**
 * The tracés of one copy of a plan (its logical identity and the digest of its bytes), every page that has some, for the
 * detail of a poste: each tracé with its value, the totals by poste, the postes whose tracés are frozen (sent), and
 * whether this member may draw now (for the poste asked, when one is). An affaire or a copy the member may not read is
 * not found.
 */
export async function readPlanTraces(projectId: string, query: { planLogicalId: string; planContentSha256: string;
  itemId?: string | null; probe?: { page: number; planFileId: string; geometry: StoredPage["geometry"] } | null }): Promise<PlanTracesView> {
  await getAuthenticatedTakeoffContext();
  const access = await requireAffaireAccess(projectId, "read");
  const planLogicalId = query.planLogicalId.toLowerCase();
  const digest = query.planContentSha256.toLowerCase();
  const itemId = query.itemId?.toLowerCase() ?? null;
  const { data, error } = await clientOf(access).rpc("read_takeoff_plan_traces", {
    p_project_id: access.project.id, p_plan_logical_id: planLogicalId, p_plan_content_sha256: digest,
    ...(itemId ? { p_item_id: itemId } : {}),
  });
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (data === null) throw notFound(NOT_READABLE, undefined, "TAKEOFF_TRACES_NOT_FOUND");
  const parsed = storedSchema.safeParse(data);
  if (!parsed.success) throw new Error("Tracés du plan illisibles en base.");
  const stored = parsed.data;
  const { scales, readings } = await readPageScales(access, digest, stored.pages);
  const pages = stored.pages.map((entry) => pageView(entry, scales.get(entry.page) ?? null,
    readings.get(entry.page) ?? EMPTY_SCALE_READINGS_SHA256));
  // A page with no tracé yet, asked as the screen registers it: its own scale read the same way, nothing written. Its
  // first command registers that geometry, or is refused if the screen's differs.
  const asked = query.probe && !stored.pages.some((entry) => entry.page === query.probe!.page) ? query.probe : null;
  const probeScales = asked ? await readPageScales(access, digest, [{ page: asked.page, revision: 1, geometry: asked.geometry,
    plan_file_id: asked.planFileId.toLowerCase(), plan_generation: null, hand_scale: null, traces: [] }]) : null;
  const probe = asked ? { page: asked.page, size: { width: asked.geometry.width, height: asked.geometry.height },
    scale: probeScales?.scales.get(asked.page) ?? null } : null;
  const sentItemIds = stored.sent_item_ids.map((id) => id.toLowerCase());
  const reason = readOnlyReason(access) ?? (itemId && sentItemIds.includes(itemId) ? "sent" : null);
  const [names, postes] = await Promise.all([
    memberNames(access, [
      ...pages.flatMap((entry) => [...entry.traces.map((trace) => trace.createdBy), ...(entry.handScale ? [entry.handScale.setBy] : [])]),
    ]),
    posteLabels(access, pages.flatMap((entry) => entry.traces.map((trace) => trace.itemId))),
  ]);
  return {
    planLogicalId,
    planContentSha256: digest,
    itemId,
    pages,
    totals: postTotals(pages),
    sentItemIds,
    edit: { allowed: reason === null, reason },
    viewerId: access.context.userId,
    names,
    postes,
    ...(query.probe ? { probe } : {}),
  };
}

function refusalError(code: PlanTraceEditRefusal, details?: unknown) {
  const message = PLAN_TRACE_EDIT_REFUSALS[code];
  switch (code) {
    case "TAKEOFF_TRACES_FORBIDDEN":
      return forbidden(message, undefined, code);
    case "TAKEOFF_TRACES_PLAN_NOT_FOUND":
    case "TAKEOFF_TRACES_ITEM_NOT_FOUND":
    case "TAKEOFF_TRACES_TRACE_NOT_FOUND":
      return notFound(message, undefined, code);
    case "TAKEOFF_TRACES_INTENT_CONFLICT":
    case "TAKEOFF_TRACES_TRACE_CONFLICT":
    case "TAKEOFF_TRACES_FILL_OVERLAP":
    case "TAKEOFF_TRACES_PAGE_GEOMETRY_CONFLICT":
    case "TAKEOFF_TRACES_PLAN_SENT":
    case "TAKEOFF_TRACES_ITEM_REMOVED":
      return conflict(message, undefined, code);
    case "TAKEOFF_TRACES_SCALE_REFUSED":
      return unprocessableEntity(typeof details === "string" ? details : message, undefined, code);
    default:
      return badRequest(message, undefined, code);
  }
}

/**
 * The command of a drawing session on one page: checked here (the page descriptor, every shape with its sentence, every
 * hand scale with scale.ts's), the right first, then the database's command with the member's own session, which decides
 * everything again under its locks. A stale revision is an answer (« stale »), not an error: the screen reloads the page.
 * Every add is checked first against the tracés kept on its page (checkOverlaps); `overlapCheck: false` is the carry-over
 * of a revision's tracés only (revision-transfer-server.ts), whose own preview shows the tracés already on the new copy
 * and is confirmed there.
 */
export async function editPlanTraces(projectId: string, input: unknown, options: { overlapCheck?: boolean } = {}):
  Promise<PlanTraceEditResult> {
  // Who asks first: a caller without a session learns nothing of what a command must hold.
  await getAuthenticatedTakeoffContext();
  const command = planTraceCommandSchema.safeParse(input);
  if (!command.success) {
    const handRefusals: readonly string[] = [PLAN_TRACE_SCALE_REFUSALS.hand_too_short, PLAN_TRACE_SCALE_REFUSALS.hand_implausible];
    const scale = command.error.issues.find((issue) => handRefusals.includes(issue.message));
    if (scale) throw refusalError("TAKEOFF_TRACES_SCALE_REFUSED", scale.message);
    const issue = command.error.issues.find((entry) => entry.code === "custom");
    throw unprocessableEntity(issue?.message ?? PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_INVALID, undefined, "TAKEOFF_TRACES_INVALID");
  }
  const access = await requireAffaireAccess(projectId, "read");
  // A member who may not operate is refused before the command; the command checks the right again.
  if (readOnlyReason(access) !== null) throw refusalError("TAKEOFF_TRACES_FORBIDDEN");
  // What the member accepted is the server's to judge; the database's command never sees it (its shape is closed).
  const { overlaps_accepted: accepted = [], ...forDatabase } = command.data;
  const overlaps = options.overlapCheck === false ? { answer: null, kept: [] } : await checkOverlaps(access, forDatabase, accepted);
  if (overlaps.answer) return overlaps.answer;
  const { data, error } = await clientOf(access).rpc("edit_takeoff_plan_traces", {
    p_project_id: access.project.id, p_command: forDatabase as unknown as Json,
  });
  if (error) {
    const refusal = planTraceEditRefusal(error.message);
    throw refusal ? refusalError(refusal) : mapSupabaseError(error, EDIT_FAILURE);
  }
  const result = planTraceEditResultSchema.safeParse(data);
  if (!result.success) throw new Error("Réponse illisible de l’enregistrement des tracés.");
  if (result.data.outcome === "applied") logKeptOverlaps(access, forDatabase, overlaps.kept);
  return result.data;
}

type DatabaseCommand = Omit<PlanTraceCommand, "overlaps_accepted">;
type AcceptedOverlap = NonNullable<PlanTraceCommand["overlaps_accepted"]>[number];
type KeptOverlap = { check: TraceOverlapCheck; reason: AcceptedOverlap["reason"] };

/**
 * The overlap check of a command's adds (trace-overlap.ts), against the live tracés of its page, every poste's, read
 * with the member's session and the affaire's read rule (public.read_takeoff_plan_traces), and against the adds before
 * them in the command. Authoritative for what the database's command writes: it runs only when the page is at the
 * revision the command saw, and the command writes nothing at any other (« stale »), so the tracés compared are those the
 * add joins. A surface (filled or traced by hand) over its own poste's surface is refused (D88); any other overlap the
 * member has not kept
 * « quand même » (with a reason, when another poste's tracé is concerned) answers « overlap », nothing written.
 */
async function checkOverlaps(access: AffaireAccess, command: DatabaseCommand, accepted: readonly AcceptedOverlap[]):
  Promise<{ answer: PlanTraceEditResult | null; kept: KeptOverlap[] }> {
  const none = { answer: null, kept: [] };
  const adds: OverlapAdd[] = command.gestures.flatMap((gesture) => (gesture.type === "add" ? [{ id: gesture.id.toLowerCase(),
    itemId: gesture.item_id.toLowerCase(), kind: gesture.kind, origin: gesture.origin, points: gesture.points }] : []));
  if (!adds.length) return none;
  const { data, error } = await clientOf(access).rpc("read_takeoff_plan_traces", { p_project_id: access.project.id,
    p_plan_logical_id: command.page.plan_logical_id.toLowerCase(), p_plan_content_sha256: command.page.plan_content_sha256 });
  if (error) throw mapSupabaseError(error, EDIT_FAILURE);
  // Nothing readable: the command decides (its own right, its own refusals).
  if (data === null) return none;
  const parsed = storedSchema.safeParse(data);
  if (!parsed.success) throw new Error("Tracés du plan illisibles en base.");
  const page = parsed.data.pages.find((entry) => entry.page === command.page.page) ?? null;
  // Another revision than the one seen: the command answers « stale » or « replayed » and writes nothing.
  if ((page?.revision ?? 0) !== command.seen_revision) return none;
  const geometry = page?.geometry ?? command.page.geometry;
  // What the same command removes is not there once it is applied: an add is never compared with it.
  const removed = new Set(command.gestures.flatMap((gesture) => (gesture.type === "remove" ? [gesture.id.toLowerCase()] : [])));
  const live: OverlapTrace[] = (page?.traces ?? []).filter((trace) => !removed.has(trace.id.toLowerCase()))
    .map((trace) => ({ id: trace.id.toLowerCase(), itemId: trace.item_id.toLowerCase(), kind: trace.kind, points: trace.points }));
  // More points than a page keeps: the command would be refused anyway; refused here, before any comparison.
  if (overlapCheckTooLarge(adds, live)) throw refusalError("TAKEOFF_TRACES_LIMIT_EXCEEDED");
  const checks = checkTraceOverlaps(adds, live, { width: geometry.width, height: geometry.height });
  if (checks.some((check) => check.refused)) throw refusalError("TAKEOFF_TRACES_FILL_OVERLAP");
  const reasons = new Map(accepted.map((entry) => [entry.id.toLowerCase(), entry.reason]));
  const open = checks.filter((check) => {
    const reason = reasons.get(check.id);
    return reason === undefined || (reason === null && check.with.some((entry) => !entry.samePoste));
  });
  if (open.length) {
    return { answer: { outcome: "overlap", revision: command.seen_revision, overlaps: open.map((check) => ({ id: check.id,
      with: check.with.map((entry) => ({ traceId: entry.traceId, itemId: entry.itemId })) })) }, kept: [] };
  }
  return { answer: null, kept: checks.map((check) => ({ check, reason: reasons.get(check.id) ?? null })) };
}

/**
 * The member's choice for each tracé kept « quand même », written to the server's log: the journal of the tracés
 * (public.takeoff_plan_trace_events) is the database command's own and its shape is closed, so recording it there needs
 * a migration (not made). Identities, the reason's code and the common part on paper only.
 */
function logKeptOverlaps(access: AffaireAccess, command: DatabaseCommand, kept: readonly KeptOverlap[]) {
  for (const { check, reason } of kept) {
    console.info("takeoff.plan_traces.overlap_kept", {
      tenant_id: access.context.tenantId, project_id: access.project.id, actor_id: access.context.userId,
      plan_logical_id: command.page.plan_logical_id.toLowerCase(), page: command.page.page, trace_id: check.id, kind: check.kind,
      reason, with: check.with.map((entry) => ({ trace_id: entry.traceId, item_id: entry.itemId, same_poste: entry.samePoste,
        // Paper millimetres along the run, or square millimetres of paper.
        shared_paper: check.kind === "length" ? entry.shared * MM_PER_POINT : entry.shared * MM_PER_POINT * MM_PER_POINT })),
    });
  }
}
