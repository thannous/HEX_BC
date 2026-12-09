import "server-only";

import { z } from "zod";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { readCountMarkSummariesForAccess } from "@/lib/takeoff/count-marks-server";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { readPlanTraces } from "@/lib/takeoff/plan-traces/server";
import type { PlanTraceSum, PlanTraceValue } from "@/lib/takeoff/plan-traces/values";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import { VectorPageRecordSchema, type VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import {
  ROOM_OUTLINE_GROUP_ID,
  roomOutlineScaleUsable,
  roomOutlineSheetScaleUsable,
} from "@/lib/takeoff/vectors/room-outlines";

import {
  PLAN_LAYERS_LIMITS,
  planLayersResponseSchema,
  type PlanLayerCountMark,
  type PlanLayerItemSummary,
  type PlanLayerPoint,
  type PlanLayerRoom,
  type PlanLayerTrace,
  type PlanLayersResponse,
} from "./contracts";

const READ_FAILURE = "Impossible de lire les calques de cette feuille.";
const ROOM_OUTLINE_PROPOSAL_SOURCE = "room_outline_proposal";
const COUNT_MARKS_PAGE_SIZE = 500;

type QueryBuilder = {
  eq: (column: string, value: unknown) => QueryBuilder;
  in: (column: string, values: readonly unknown[]) => QueryBuilder;
  order: (column: string, options?: { ascending?: boolean }) => QueryBuilder;
  range: (from: number, to: number) => Promise<{ data: unknown; error: unknown }>;
  limit: (count: number) => Promise<{ data: unknown; error: unknown }>;
  maybeSingle: () => Promise<{ data: unknown; error: unknown }>;
};

type Client = {
  from: (table: string) => {
    select: (columns: string, options?: { count?: "exact" }) => QueryBuilder;
  };
};

const clientOf = (access: AffaireAccess) => access.context.supabase as unknown as Client;

const close = (left: number, right: number) => Math.abs(left - right) <= 0.001 * Math.max(left, right);

const sealedSourceSchema = z.object({
  document_id: z.string(),
  kind: z.string(),
  active: z.boolean(),
  confirmed: z.boolean(),
  plan_set_id: z.string().nullable().optional(),
  content_hash: z.string().nullable().optional(),
});

/** `listed`: the entry was found in the latest revision of the list (the poste is in the current list). */
type ItemLabelEntry = { label: string; expectedUnit: string | null; listed: boolean };
/** Earlier revisions of the list read at once for the items the latest one no longer holds. */
const LABEL_REVISIONS_AT_ONCE = 6;

async function readItemLabels(access: AffaireAccess, itemIds: readonly string[]): Promise<Map<string, ItemLabelEntry>> {
  const labels = new Map<string, ItemLabelEntry>();
  const uniqueIds = [...new Set(itemIds.map((id) => id.toLowerCase()))];
  if (!uniqueIds.length) return labels;

  const client = clientOf(access);
  const { context, project } = access;
  const revisionsResult = await readAllRows<{ id: string; revision: number }, unknown>(() =>
    client
      .from("takeoff_list_revisions")
      .select("id, revision", { count: "exact" })
      .eq("tenant_id", context.tenantId)
      .eq("project_id", project.id) as never,
  );
  if (revisionsResult.error) throw mapSupabaseError(revisionsResult.error as never, READ_FAILURE);

  const orderedRevisions = [...(revisionsResult.data ?? [])].sort((a, b) => b.revision - a.revision);
  const readRevision = (revisionId: string, ids: readonly string[]) =>
    readAllRowsInChunks<{ item_id: string; label: string; expected_unit: string | null }, unknown>(
      ids,
      (chunk) =>
        client
          .from("takeoff_list_revision_entries")
          .select("item_id, label, expected_unit", { count: "exact" })
          .eq("tenant_id", context.tenantId)
          .eq("project_id", project.id)
          .eq("revision_id", revisionId)
          .in("item_id", chunk) as never,
      { primaryKey: "item_id" },
    );

  // Each item's label in the newest revision that holds it: the latest list first, then the items it no longer holds in
  // the earlier revisions, several at once (LABEL_REVISIONS_AT_ONCE) instead of one after the other.
  let remainingIds = uniqueIds;
  for (let start = 0; start < orderedRevisions.length && remainingIds.length; ) {
    const listed = start === 0;
    const batch = orderedRevisions.slice(start, listed ? 1 : start + LABEL_REVISIONS_AT_ONCE);
    start += batch.length;
    const asked = remainingIds;
    const results = await Promise.all(batch.map((rev) => readRevision(rev.id, asked)));
    // Newest revision first: an item keeps the label of the newest one that holds it.
    for (const entriesResult of results) {
      if (entriesResult.error) throw mapSupabaseError(entriesResult.error as never, READ_FAILURE);
      for (const entry of entriesResult.data ?? []) {
        const key = entry.item_id.toLowerCase();
        if (!labels.has(key)) {
          labels.set(key, { label: entry.label, expectedUnit: entry.expected_unit ?? null, listed });
        }
      }
    }
    remainingIds = remainingIds.filter((id) => !labels.has(id));
  }

  return labels;
}

type CountPageRow = {
  id: string;
  plan_file_id: string | null;
  width: number;
  height: number;
  rotation: number;
};

type AnswerRow = {
  id: string;
  item_id: string;
  plan_file_id: string | null;
  plan_content_sha256: string | null;
  reading_revision: number;
};

type AttributionRow = {
  mark_id: string;
  answer_id: string;
  state: "retained" | "proposed" | "to_attribute";
  mark: { id: string; x: number; y: number; origin: "machine" | "manual" } | null;
};

async function readSheetCountMarks(
  access: AffaireAccess,
  planLogicalId: string,
  digest: string,
  page: number,
): Promise<{
  countMarks: PlanLayerCountMark[];
  truncated: boolean;
  retainedTruncated: boolean;
  countPage: CountPageRow | null;
  answerPlanFileIds: string[];
  answerToItem: Map<string, string>;
}> {
  const client = clientOf(access);
  const { context, project } = access;

  const [pageResult, answersResult] = await Promise.all([
    client
      .from("takeoff_count_pages")
      .select("id, plan_file_id, width, height, rotation")
      .eq("tenant_id", context.tenantId)
      .eq("project_id", project.id)
      .eq("plan_logical_id", planLogicalId)
      .eq("plan_content_sha256", digest)
      .eq("page", page)
      .maybeSingle(),
    readAllRows<AnswerRow, unknown>(() =>
      client
        .from("takeoff_item_answers")
        .select("id, item_id, plan_file_id, plan_content_sha256, reading_revision", { count: "exact" })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("plan_logical_id", planLogicalId)
        .eq("comparison_only", false) as never,
    ),
  ]);

  if (pageResult.error) throw mapSupabaseError(pageResult.error as never, READ_FAILURE);
  if (answersResult.error) throw mapSupabaseError(answersResult.error as never, READ_FAILURE);

  const countPage = (pageResult.data as CountPageRow | null) ?? null;
  const answers = answersResult.data ?? [];

  // Keep only the latest reading_revision per item_id (current answer for this logical plan),
  // matching count-marks-server.ts, and keep those whose sealed bytes match the displayed digest.
  const latestByItem = new Map<string, AnswerRow>();
  for (const row of answers) {
    const key = row.item_id.toLowerCase();
    const known = latestByItem.get(key);
    if (!known || row.reading_revision > known.reading_revision) {
      latestByItem.set(key, row);
    }
  }

  const answerToItem = new Map<string, string>();
  const answerPlanFileIds = new Set<string>();
  for (const row of latestByItem.values()) {
    if (row.plan_content_sha256?.toLowerCase() !== digest) continue;
    answerToItem.set(row.id.toLowerCase(), row.item_id.toLowerCase());
    if (row.plan_file_id) answerPlanFileIds.add(row.plan_file_id.toLowerCase());
  }

  if (!countPage || answerToItem.size === 0) {
    return {
      countMarks: [],
      truncated: false,
      retainedTruncated: false,
      countPage,
      answerPlanFileIds: [...answerPlanFileIds],
      answerToItem,
    };
  }

  const currentAnswerIds = [...answerToItem.keys()];
  // Retained marks first and apart: a page full of proposals never pushes a retained one out of the read.
  const retained = await readAttributions(client, access, countPage.id, currentAnswerIds, answerToItem, ["retained"],
    PLAN_LAYERS_LIMITS.retainedCountMarksPerPage);
  const others = await readAttributions(client, access, countPage.id, currentAnswerIds, answerToItem, ["proposed", "to_attribute"],
    PLAN_LAYERS_LIMITS.countMarksPerPage);

  return {
    countMarks: [...retained.collected, ...others.collected],
    truncated: retained.truncated || others.truncated,
    retainedTruncated: retained.truncated,
    countPage,
    answerPlanFileIds: [...answerPlanFileIds],
    answerToItem,
  };
}

/** The attributions of the page in `states` for the answers given, at most `limit` (and whether more were there). */
async function readAttributions(client: Client, access: AffaireAccess, pageId: string, answerIds: readonly string[],
  answerToItem: ReadonlyMap<string, string>, states: readonly AttributionRow["state"][], limit: number) {
  const { context, project } = access;
  const collected: PlanLayerCountMark[] = [];
  let truncated = false;

  // Paginate within each answer chunk in batches <= 500 (well under PostgREST max_rows = 1000),
  // ordered deterministically by the composite primary key (mark_id, answer_id), stopping once limit + 1 is reached.
  const CHUNK_SIZE = 100;
  for (let offset = 0; offset < answerIds.length; offset += CHUNK_SIZE) {
    if (collected.length > limit) {
      truncated = true;
      break;
    }
    const chunk = answerIds.slice(offset, offset + CHUNK_SIZE);
    let rangeFrom = 0;
    while (collected.length <= limit) {
      const pageSize = Math.min(COUNT_MARKS_PAGE_SIZE, limit - collected.length + 1);
      const { data, error } = await client
        .from("takeoff_count_mark_attributions")
        .select(
          "mark_id, answer_id, state, mark:takeoff_count_marks!takeoff_count_mark_attributions_mark_fkey(id, x, y, origin)",
        )
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("page_id", pageId)
        .in("state", states)
        .in("answer_id", chunk)
        .order("mark_id", { ascending: true })
        .order("answer_id", { ascending: true })
        .range(rangeFrom, rangeFrom + pageSize - 1);

      if (error) throw mapSupabaseError(error as never, READ_FAILURE);
      const rows = (data ?? []) as AttributionRow[];
      for (const row of rows) {
        const mark = row.mark;
        const itemId = answerToItem.get(row.answer_id.toLowerCase());
        if (!mark || !itemId) continue;
        const x = Number(mark.x);
        const y = Number(mark.y);
        if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) continue;
        collected.push({
          id: mark.id.toLowerCase(),
          itemId,
          answerId: row.answer_id.toLowerCase(),
          state: row.state,
          origin: mark.origin,
          x,
          y,
        });
      }
      if (rows.length < pageSize) break;
      rangeFrom += rows.length;
    }
  }

  if (collected.length > limit) {
    truncated = true;
    collected.length = limit;
  }
  return { collected, truncated };
}

type VectorPageRow = {
  id: string;
  job_id: string;
  plan_file_id: string | null;
  source_page: number;
  size_pt: unknown;
  rotate: unknown;
  scale: unknown;
};

/** The three fields of a page's reading the rooms use (its size, rotation and scale), validated as the whole reading's. */
const roomPageGeometrySchema = VectorPageRecordSchema.pick({ size_pt: true, rotate: true, scale: true });

type JobRow = {
  id: string;
  plan_set_id: string | null;
  status: string;
  created_at: string;
  sources: unknown;
};

type RoomGeometryRow = {
  takeoff_item_id: string;
  geometry: unknown;
  item: {
    id: string;
    designation: string;
    quantity: number | null;
    is_excluded: boolean;
    metadata: unknown;
  } | null;
};

function readMetadataText(metadata: unknown, key: string): string | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const raw = (metadata as Record<string, unknown>)[key];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function flatPolygonPairs(flatPolygonM: readonly number[]): Array<[number, number]> | null {
  if (flatPolygonM.length < 6 || flatPolygonM.length % 2 !== 0) return null;
  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < flatPolygonM.length; i += 2) {
    const xM = flatPolygonM[i]!;
    const yM = flatPolygonM[i + 1]!;
    if (!Number.isFinite(xM) || !Number.isFinite(yM)) return null;
    pairs.push([xM, yM]);
  }
  return pairs.length >= 3 ? pairs : null;
}

function projectPolygonToNormalized(
  flatPolygonM: readonly number[],
  pageWidthM: number,
  pageHeightM: number,
): PlanLayerPoint[] | null {
  if (flatPolygonM.length < 6 || flatPolygonM.length % 2 !== 0) return null;
  if (!(pageWidthM > 0) || !(pageHeightM > 0)) return null;
  const points: PlanLayerPoint[] = [];
  for (let i = 0; i < flatPolygonM.length; i += 2) {
    const xM = flatPolygonM[i]!;
    const yM = flatPolygonM[i + 1]!;
    if (!Number.isFinite(xM) || !Number.isFinite(yM)) return null;
    const x = Math.min(1, Math.max(0, xM / pageWidthM));
    const y = Math.min(1, Math.max(0, yM / pageHeightM));
    points.push({ x, y });
  }
  return points.length >= 3 ? points : null;
}

async function readSheetRoomOutlines(
  access: AffaireAccess,
  digest: string,
  page: number,
  candidatePlanFileIds: readonly string[],
  expectedGeometry: { width: number; height: number; rotation: number } | null,
): Promise<{ rooms: PlanLayerRoom[]; truncated: boolean }> {
  const uniqueFileIds = [...new Set(candidatePlanFileIds.map((id) => id.toLowerCase()))];
  if (!uniqueFileIds.length) return { rooms: [], truncated: false };

  const client = clientOf(access);
  const { context, project } = access;

  const vpResult = await readAllRowsInChunks<VectorPageRow, unknown>(
    uniqueFileIds,
    (ids) =>
      client
        .from("takeoff_vector_pages")
        // The reading's size, rotation and scale only: not its groups and cotes, which can weigh megabytes per page.
        .select("id, job_id, plan_file_id, source_page, size_pt:reading->size_pt, rotate:reading->rotate, scale:reading->scale",
          { count: "exact" })
        .eq("tenant_id", context.tenantId)
        .in("plan_file_id", ids)
        .eq("source_page", page) as never,
  );
  if (vpResult.error) throw mapSupabaseError(vpResult.error as never, READ_FAILURE);

  const vectorPages = vpResult.data ?? [];
  if (!vectorPages.length) return { rooms: [], truncated: false };

  const jobIds = [...new Set(vectorPages.map((row) => row.job_id.toLowerCase()))];
  const jobsResult = await readAllRowsInChunks<JobRow, unknown>(
    jobIds,
    (ids) =>
      client
        .from("takeoff_jobs")
        .select("id, plan_set_id, status, created_at, sources:preparation_snapshot->preparation->sources", {
          count: "exact",
        })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .in("status", ["completed", "applied"])
        .in("id", ids) as never,
  );
  if (jobsResult.error) throw mapSupabaseError(jobsResult.error as never, READ_FAILURE);

  const jobsById = new Map<string, JobRow>();
  for (const job of jobsResult.data ?? []) jobsById.set(job.id.toLowerCase(), job);

  let matched: {
    vectorPageId: string;
    jobId: string;
    createdAt: string;
    sizePt: readonly [number, number];
    scale: VectorPageRecord["scale"];
    pageDenominator: number | null;
  } | null = null;

  for (const vp of vectorPages) {
    if (!vp.plan_file_id) continue;
    const job = jobsById.get(vp.job_id.toLowerCase());
    if (!job?.plan_set_id || !Array.isArray(job.sources)) continue;
    const sealed = job.sources.some((entry) => {
      const parsed = sealedSourceSchema.safeParse(entry);
      return (
        parsed.success
        && parsed.data.kind === "plan"
        && parsed.data.active
        && parsed.data.confirmed
        && parsed.data.plan_set_id === job.plan_set_id
        && parsed.data.document_id.toLowerCase() === vp.plan_file_id!.toLowerCase()
        && parsed.data.content_hash?.toLowerCase() === digest
      );
    });
    if (!sealed) continue;

    const reading = roomPageGeometrySchema.safeParse({ size_pt: vp.size_pt, rotate: vp.rotate, scale: vp.scale });
    if (!reading.success) continue;
    const { size_pt: sizePt, rotate, scale } = reading.data;
    if (
      expectedGeometry
      && (!close(sizePt[0], expectedGeometry.width)
        || !close(sizePt[1], expectedGeometry.height)
        || rotate !== expectedGeometry.rotation)
    ) {
      continue;
    }
    const zones = scale.zones ?? [];
    const sheetUsable = scale.reason !== "ambiguous_scale" && roomOutlineSheetScaleUsable(scale);
    const pageDenominator = sheetUsable ? (scale.denominator ?? scale.calibration?.denominator ?? null) : null;
    const hasVerifiedZone = scale.status === "zoned" && zones.some((z) => z.status === "verified" && z.denominator > 0);
    if (!(pageDenominator && pageDenominator > 0) && !hasVerifiedZone) continue;

    const vpId = vp.id.toLowerCase();
    if (
      !matched
      || job.created_at > matched.createdAt
      || (job.created_at === matched.createdAt && vpId > matched.vectorPageId)
    ) {
      matched = {
        vectorPageId: vpId,
        jobId: job.id.toLowerCase(),
        createdAt: job.created_at,
        sizePt,
        scale,
        pageDenominator: pageDenominator && pageDenominator > 0 ? pageDenominator : null,
      };
    }
  }

  if (!matched) return { rooms: [], truncated: false };

  const limit = PLAN_LAYERS_LIMITS.roomsPerPage;
  const geomResult = await readAllRows<RoomGeometryRow, unknown>(
    () =>
      client
        .from("takeoff_item_geometries")
        .select("takeoff_item_id, geometry, item:takeoff_items(id, designation, quantity, is_excluded, metadata)", {
          count: "exact",
        })
        .eq("tenant_id", context.tenantId)
        .eq("job_id", matched.jobId)
        .eq("vector_page_id", matched.vectorPageId) as never,
    { primaryKey: "takeoff_item_id" },
  );
  if (geomResult.error) throw mapSupabaseError(geomResult.error as never, READ_FAILURE);

  const zones = matched.scale.zones ?? [];
  const rooms: PlanLayerRoom[] = [];
  let truncated = false;

  for (const row of geomResult.data ?? []) {
    const item = row.item;
    if (!item || item.is_excluded !== false) continue;
    if (readMetadataText(item.metadata, "source") !== ROOM_OUTLINE_PROPOSAL_SOURCE) continue;
    const geom = row.geometry as {
      kind?: unknown;
      groups?: unknown;
      polygon_m?: unknown;
      holes_m?: unknown;
      area_m2?: unknown;
      scale_zone?: unknown;
    } | null;
    if (
      geom?.kind !== "surface"
      || !Array.isArray(geom.groups)
      || !geom.groups.includes(ROOM_OUTLINE_GROUP_ID)
      || !Array.isArray(geom.polygon_m)
    ) {
      continue;
    }

    const polygonPairs = flatPolygonPairs(geom.polygon_m as number[]);
    if (!polygonPairs) continue;

    let denominator: number | null = null;
    if (typeof geom.scale_zone === "number" && Number.isInteger(geom.scale_zone)) {
      const zone = zones[geom.scale_zone];
      if (zone && zone.status === "verified" && zone.denominator > 0) {
        denominator = zone.denominator;
      }
    } else if (matched.pageDenominator && roomOutlineScaleUsable(matched.scale, polygonPairs)) {
      denominator = matched.pageDenominator;
    }
    if (!denominator || !(denominator > 0)) continue;

    const pageWidthM = pointsToMetres(matched.sizePt[0], denominator);
    const pageHeightM = pointsToMetres(matched.sizePt[1], denominator);
    const points = projectPolygonToNormalized(geom.polygon_m as number[], pageWidthM, pageHeightM);
    if (!points) continue;
    const areaM2 = typeof geom.area_m2 === "number" && geom.area_m2 > 0 ? geom.area_m2 : Number(item.quantity ?? 0);
    if (!(areaM2 > 0) || !Number.isFinite(areaM2)) continue;
    const holes: PlanLayerPoint[][] = [];
    if (Array.isArray(geom.holes_m)) {
      for (const hole of geom.holes_m) {
        if (!Array.isArray(hole)) continue;
        const normalizedHole = projectPolygonToNormalized(hole as number[], pageWidthM, pageHeightM);
        if (normalizedHole) holes.push(normalizedHole);
      }
    }
    if (rooms.length >= limit) {
      truncated = true;
      break;
    }
    rooms.push({
      itemId: row.takeoff_item_id.toLowerCase(),
      jobId: matched.jobId,
      designation: item.designation.trim() || "Pièce mesurée",
      finishTag: readMetadataText(item.metadata, "finish_tag"),
      areaM2,
      points,
      holes,
    });
  }

  rooms.sort((left, right) => left.designation.localeCompare(right.designation, "fr-FR"));
  return { rooms, truncated };
}

type DecisionRow = { answer_id: string; kind: string; marks_revision: number | null };

/**
 * What the answers holding marks on the page decided, read as the item table reads it (item-table-server.ts,
 * markedQuantities): an acceptance stands for the marks it was taken on, its marks revision (none recorded: 0) being the
 * answer's current one (the marks' summary); a later correction of the marks, a set aside or a reopening (« none ») is no
 * acceptance. An accepted answer took its marks still attributed to it (proposed, to attribute) as a retained one does.
 * Per poste, its totals over every page of its answer: the marks retained, and the marks an acceptance took.
 */
async function readCountDecisions(access: AffaireAccess, answerIds: readonly string[], answerToItem: ReadonlyMap<string, string>) {
  const acceptedAnswerIds = new Set<string>();
  const retainedTotals = new Map<string, number>();
  const acceptedTotals = new Map<string, number>();
  if (!answerIds.length) return { acceptedAnswerIds, retainedTotals, acceptedTotals };
  const client = clientOf(access);
  const { context, project } = access;
  const decisions = await readAllRowsInChunks<DecisionRow, unknown>(
    answerIds,
    (ids) =>
      client
        .from("takeoff_item_answer_decisions")
        .select("answer_id, kind, marks_revision", { count: "exact" })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("kind", "accepted")
        .in("answer_id", ids) as never,
    { primaryKey: "answer_id" },
  );
  if (decisions.error) throw mapSupabaseError(decisions.error as never, READ_FAILURE);
  const summaries = await readCountMarkSummariesForAccess(access, answerIds);
  const summaryOf = (answerId: string) => Object.entries(summaries).find(([id]) => id.toLowerCase() === answerId)?.[1];
  for (const row of decisions.data ?? []) {
    const answerId = row.answer_id.toLowerCase();
    const summary = summaryOf(answerId);
    if (row.kind !== "accepted" || !summary || (row.marks_revision ?? 0) !== summary.revision) continue;
    acceptedAnswerIds.add(answerId);
    const itemId = answerToItem.get(answerId);
    if (itemId) acceptedTotals.set(itemId, (acceptedTotals.get(itemId) ?? 0) + summary.retained + summary.proposed + summary.toAttribute);
  }
  for (const [answerId, summary] of Object.entries(summaries)) {
    const itemId = answerToItem.get(answerId.toLowerCase());
    if (itemId && summary) retainedTotals.set(itemId, (retainedTotals.get(itemId) ?? 0) + summary.retained);
  }
  return { acceptedAnswerIds, retainedTotals, acceptedTotals };
}

function isTracesNotFound(error: unknown): boolean {
  return (
    typeof error === "object"
    && error !== null
    && "code" in error
    && (error as { code?: unknown }).code === "TAKEOFF_TRACES_NOT_FOUND"
  );
}

function mapTraceValue(value: PlanTraceValue): PlanLayerTrace["value"] {
  if ("refused" in value) return null;
  return value.measure === "length"
    ? { value: value.metres, unit: "m" }
    : { value: value.squareMetres, unit: "m2" };
}

/**
 * Aggregates read-only multi-poste layers for one displayed plan sheet page:
 * hand-drawn lengths/surfaces (`plan-traces`), active count marks (`count-marks`),
 * and saved room outlines (`room_outline_proposal`), all under the caller's RLS session.
 */
export async function readPlanLayers(
  projectId: string,
  query: {
    planLogicalId: string;
    planContentSha256: string;
    page: number;
    planFileId?: string | null;
  },
): Promise<PlanLayersResponse> {
  await getAuthenticatedTakeoffContext();
  const access = await requireAffaireAccess(projectId, "read");
  const planLogicalId = query.planLogicalId.toLowerCase();
  const digest = query.planContentSha256.toLowerCase();
  const page = query.page;

  const [tracesView, countResult] = await Promise.all([
    readPlanTraces(projectId, { planLogicalId, planContentSha256: digest, itemId: null }).catch((error) => {
      if (isTracesNotFound(error)) return null;
      throw error;
    }),
    readSheetCountMarks(access, planLogicalId, digest, page),
  ]);

  const tracePage = tracesView?.pages.find((entry) => entry.page === page) ?? null;
  const traces: PlanLayerTrace[] = (tracePage?.traces ?? []).map((trace) => ({
    id: trace.id.toLowerCase(),
    itemId: trace.itemId.toLowerCase(),
    kind: trace.kind,
    origin: trace.origin,
    points: trace.points,
    value: mapTraceValue(trace.value),
  }));

  const candidatePlanFileIds: string[] = [
    ...(query.planFileId ? [query.planFileId] : []),
    ...(countResult.countPage?.plan_file_id ? [countResult.countPage.plan_file_id] : []),
    ...countResult.answerPlanFileIds,
  ];
  const expectedGeometry = tracePage
    ? tracePage.geometry
    : countResult.countPage
      ? {
          width: countResult.countPage.width,
          height: countResult.countPage.height,
          rotation: countResult.countPage.rotation,
        }
      : null;

  const allItemIds = [
    ...traces.map((trace) => trace.itemId),
    ...countResult.countMarks.map((mark) => mark.itemId),
  ];

  // The answers whose poste retained a mark here: their totals over every page say « 2 ici · 7 au total ».
  const markedAnswers = [...new Set(countResult.countMarks.map((mark) => mark.answerId))];
  const [labels, roomResult, decided] = await Promise.all([
    readItemLabels(access, allItemIds),
    readSheetRoomOutlines(access, digest, page, candidatePlanFileIds, expectedGeometry),
    readCountDecisions(access, markedAnswers, countResult.answerToItem),
  ]);
  const traceTotals = new Map((tracesView?.totals ?? []).map((entry) => [entry.itemId.toLowerCase(), entry]));
  const sumOf = (sum: PlanTraceSum | null | undefined) => (sum && !("refused" in sum) && sum.leftOut === 0 ? sum.total : null);

  const summaryByItem = new Map<
    string,
    {
      countMarks: number;
      retainedCountMarks: number;
      lengthTraceCount: number;
      lengthValues: number[];
      surfaceTraceCount: number;
      surfaceValues: number[];
    }
  >();

  const ensureSummary = (itemId: string) => {
    let entry = summaryByItem.get(itemId);
    if (!entry) {
      entry = {
        countMarks: 0,
        retainedCountMarks: 0,
        lengthTraceCount: 0,
        lengthValues: [],
        surfaceTraceCount: 0,
        surfaceValues: [],
      };
      summaryByItem.set(itemId, entry);
    }
    return entry;
  };

  for (const mark of countResult.countMarks) {
    const entry = ensureSummary(mark.itemId);
    entry.countMarks += 1;
    if (mark.state === "retained") entry.retainedCountMarks += 1;
  }

  for (const trace of traces) {
    const entry = ensureSummary(trace.itemId);
    if (trace.kind === "length") {
      entry.lengthTraceCount += 1;
      if (trace.value?.unit === "m") entry.lengthValues.push(trace.value.value);
    } else {
      entry.surfaceTraceCount += 1;
      if (trace.value?.unit === "m2") entry.surfaceValues.push(trace.value.value);
    }
  }

  const round2 = (value: number) => Math.round(value * 100) / 100;
  const items: PlanLayerItemSummary[] = [...summaryByItem.entries()]
    .map(([itemId, stats]) => {
      const meta = labels.get(itemId);
      const lengthComplete = stats.lengthTraceCount > 0 && stats.lengthValues.length === stats.lengthTraceCount;
      const surfaceComplete = stats.surfaceTraceCount > 0 && stats.surfaceValues.length === stats.surfaceTraceCount;
      const totals = traceTotals.get(itemId);
      const lengthTotal = sumOf(totals?.length);
      const surfaceTotal = sumOf(totals?.surface);
      return {
        itemId,
        label: meta?.label ?? "Poste sans libellé",
        listed: meta?.listed ?? false,
        retainedCountMarksTotal: decided.retainedTotals.get(itemId) ?? null,
        acceptedCountMarksTotal: decided.acceptedTotals.get(itemId) ?? null,
        lengthMTotal: lengthTotal === null ? null : round2(lengthTotal),
        surfaceM2Total: surfaceTotal === null ? null : round2(surfaceTotal),
        expectedUnit: meta?.expectedUnit ?? null,
        countMarks: stats.countMarks,
        retainedCountMarks: stats.retainedCountMarks,
        lengthTraceCount: stats.lengthTraceCount,
        lengthM: lengthComplete ? round2(stats.lengthValues.reduce((sum, v) => sum + v, 0)) : null,
        surfaceTraceCount: stats.surfaceTraceCount,
        surfaceM2: surfaceComplete ? round2(stats.surfaceValues.reduce((sum, v) => sum + v, 0)) : null,
      };
    })
    .sort((left, right) => left.label.localeCompare(right.label, "fr-FR") || left.itemId.localeCompare(right.itemId));

  return planLayersResponseSchema.parse({
    planLogicalId,
    planContentSha256: digest,
    page,
    items,
    traces,
    countMarks: countResult.countMarks,
    acceptedAnswerIds: [...decided.acceptedAnswerIds].sort(),
    rooms: roomResult.rooms,
    truncated: {
      countMarks: countResult.truncated,
      retainedCountMarks: countResult.retainedTruncated,
      rooms: roomResult.truncated,
    },
  });
}
