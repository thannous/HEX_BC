import "server-only";

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { unprocessableEntity } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import {
  PLAN_TRACE_COMMAND_GESTURES,
  PLAN_TRACE_EDIT_REFUSALS,
  planTraceCommandSchema,
  type PlanTraceCommand,
  type PlanTraceCommandPage,
} from "@/lib/takeoff/plan-traces/api-contracts";
import { planTracePageSchema } from "@/lib/takeoff/plan-traces/contracts";
import { roundPlanTraceCommand } from "@/lib/takeoff/plan-traces/hand-measures";
import {
  planTraceRevisionTransferApplySchema,
  planTraceRevisionTransferQuerySchema,
  type PlanTraceRevisionTransferApplyResult,
  type PlanTraceRevisionTransferPreview,
  type PlanTraceRevisionTransferQuery,
  type PlanTraceRevisionTransferSourceTrace,
} from "@/lib/takeoff/plan-traces/revision-transfer-contracts";
import { editPlanTraces, readPlanTraces } from "@/lib/takeoff/plan-traces/server";
import { VectorPageRecordSchema, type VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import type { Database } from "@/types/database";

/**
 * Server read & idempotent write operations for transferring manual plan traces
 * (`takeoff_plan_traces`) from Indice A to Indice B.
 *
 * Every read uses the member's own authenticated session under RLS, and every write
 * delegates exclusively to `editPlanTraces` (`public.edit_takeoff_plan_traces` RPC).
 */

type Client = SupabaseClient<Database>;

const READ_FAILURE = "Impossible de préparer le report des tracés à la main.";
const DEFAULT_ITEM_LABEL = "Poste sans libellé";

const clientOf = (access: AffaireAccess) => access.context.supabase as unknown as Client;

type CountPageRow = {
  id: string;
  plan_logical_id: string;
  plan_file_id: string;
  plan_generation: string | null;
  plan_content_sha256: string;
  page: number;
  geometry_version?: number;
  view_box?: unknown;
  rotation?: unknown;
  user_unit?: unknown;
  width?: unknown;
  height?: unknown;
};

type SealedAnswerRow = {
  id: string;
  plan_logical_id: string;
  plan_file_id: string;
  plan_generation: string | null;
  plan_content_sha256: string;
  published_at: string;
};

type ItemLabelEntry = {
  label: string;
  expectedUnit: string | null;
};

/**
 * Derive a deterministic RFC 4122 UUID for batch `batchIndex` of a multi-batch transfer
 * so retrying with the same `intentKey` sends identical batch intent keys.
 */
export function deriveTransferBatchIntentKey(intentKey: string, batchIndex: number): string {
  const normalized = intentKey.toLowerCase();
  if (batchIndex === 0) return normalized;
  const hash = createHash("sha256")
    .update(`mergeone:plan-traces:revision-transfer:batch:${normalized}:${batchIndex}`)
    .digest();
  const bytes = Uint8Array.from(hash.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Buffer.from(bytes).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function parseRegisteredGeometry(row: CountPageRow | null): PlanTraceCommandPage["geometry"] | null {
  if (!row || !Array.isArray(row.view_box) || row.view_box.length !== 4) return null;
  const parsed = planTracePageSchema.shape.geometry.safeParse({
    version: Number(row.geometry_version),
    view_box: row.view_box.map((value) => Number(value)),
    rotation: Number(row.rotation),
    user_unit: Number(row.user_unit),
    width: Number(row.width),
    height: Number(row.height),
  });
  return parsed.success ? parsed.data : null;
}

async function readItemLabels(
  access: AffaireAccess,
  itemIds: readonly string[],
): Promise<Map<string, ItemLabelEntry>> {
  const labels = new Map<string, ItemLabelEntry>();
  const uniqueIds = [...new Set(itemIds.map((id) => id.toLowerCase()))];
  if (!uniqueIds.length) return labels;

  const client = clientOf(access);
  const { context, project } = access;
  const revisionsResult = await readAllRows<{ id: string; revision: number }, unknown>(
    () =>
      client
        .from("takeoff_list_revisions" as never)
        .select("id, revision" as never, { count: "exact" })
        .eq("tenant_id" as never, context.tenantId as never)
        .eq("project_id" as never, project.id as never) as never,
  );
  if (revisionsResult.error) throw mapSupabaseError(revisionsResult.error as never, READ_FAILURE);

  const orderedRevisions = [...(revisionsResult.data ?? [])].sort((a, b) => b.revision - a.revision);
  let remainingIds = uniqueIds;

  for (const rev of orderedRevisions) {
    if (!remainingIds.length) break;
    const entriesResult = await readAllRowsInChunks<
      { item_id: string; label: string; expected_unit: string | null },
      unknown
    >(
      remainingIds,
      (ids) =>
        client
          .from("takeoff_list_revision_entries" as never)
          .select("item_id, label, expected_unit" as never, { count: "exact" })
          .eq("tenant_id" as never, context.tenantId as never)
          .eq("project_id" as never, project.id as never)
          .eq("revision_id" as never, rev.id as never)
          .in("item_id" as never, ids as never) as never,
      { primaryKey: "item_id" },
    );
    if (entriesResult.error) throw mapSupabaseError(entriesResult.error as never, READ_FAILURE);
    for (const entry of entriesResult.data ?? []) {
      const key = entry.item_id.toLowerCase();
      if (!labels.has(key)) {
        labels.set(key, {
          label: entry.label,
          expectedUnit: entry.expected_unit ?? null,
        });
      }
    }
    remainingIds = remainingIds.filter((id) => !labels.has(id));
  }

  return labels;
}

const sealedSourceSchema = z.object({
  document_id: z.string(),
  kind: z.string(),
  active: z.boolean(),
  confirmed: z.boolean(),
  plan_set_id: z.string().nullable().optional(),
  content_hash: z.string().nullable().optional(),
});

const close = (a: number, b: number) => Math.abs(a - b) <= 0.001 * Math.max(a, b);

async function readSealedTargetCopy(
  access: AffaireAccess,
  targetSha256: string,
  targetDocumentId?: string,
): Promise<SealedAnswerRow | null> {
  const client = clientOf(access);
  const { context, project } = access;

  if (targetDocumentId) {
    const { data, error } = await client
      .from("takeoff_item_answers" as never)
      .select("id, plan_logical_id, plan_file_id, plan_generation, plan_content_sha256, published_at" as never)
      .eq("tenant_id" as never, context.tenantId as never)
      .eq("project_id" as never, project.id as never)
      .eq("plan_logical_id" as never, targetDocumentId.toLowerCase() as never)
      .eq("plan_content_sha256" as never, targetSha256 as never)
      .order("published_at" as never, { ascending: false })
      .order("id" as never, { ascending: true })
      .limit(1);
    if (error) throw mapSupabaseError(error as never, READ_FAILURE);
    return ((data ?? []) as unknown as SealedAnswerRow[])[0] ?? null;
  }

  const { data, error } = await client
    .from("takeoff_item_answers" as never)
    .select("id, plan_logical_id, plan_file_id, plan_generation, plan_content_sha256, published_at" as never)
    .eq("tenant_id" as never, context.tenantId as never)
    .eq("project_id" as never, project.id as never)
    .eq("plan_content_sha256" as never, targetSha256 as never)
    .order("published_at" as never, { ascending: false })
    .order("id" as never, { ascending: true })
    .limit(1);
  if (error) throw mapSupabaseError(error as never, READ_FAILURE);
  return ((data ?? []) as unknown as SealedAnswerRow[])[0] ?? null;
}

/**
 * Resolve the latest sealed vector reading scale for `(planFileId, digest, page)` when the target
 * page does not yet have a `takeoff_plan_trace_pages` row. Mirrors `readPageScales` in `server.ts`.
 */
async function readSealedTargetVectorScale(
  access: AffaireAccess,
  planFileId: string,
  digest: string,
  page: number,
  registeredGeometry: PlanTraceCommandPage["geometry"] | null,
): Promise<VectorPageRecord["scale"] | null> {
  const client = clientOf(access);
  const { context, project } = access;
  const rows = await readAllRows<
    {
      id: string;
      job_id: string;
      plan_file_id: string | null;
      source_page: number;
      rotate: unknown;
      size: unknown;
      scale: unknown;
    },
    unknown
  >(
    () =>
      client
        .from("takeoff_vector_pages" as never)
        .select(
          "id, job_id, plan_file_id, source_page, rotate:reading->rotate, size:reading->size_pt, scale:reading->scale" as never,
          { count: "exact" },
        )
        .eq("tenant_id" as never, context.tenantId as never)
        .eq("plan_file_id" as never, planFileId as never)
        .eq("source_page" as never, page as never) as never,
  );
  if (rows.error) throw mapSupabaseError(rows.error as never, READ_FAILURE);
  const vectorPages = rows.data ?? [];
  if (!vectorPages.length) return null;

  const jobIds = [...new Set(vectorPages.map((row) => row.job_id))];
  const jobs = await readAllRowsInChunks<
    { id: string; plan_set_id: string | null; status: string; created_at: string; sources: unknown },
    unknown
  >(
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
  if (jobs.error) throw mapSupabaseError(jobs.error as never, READ_FAILURE);

  const sealing = new Map<string, { plan_set_id: string | null; created_at: string; sources: unknown }>();
  for (const job of jobs.data ?? []) {
    sealing.set(job.id.toLowerCase(), job);
  }

  let latest: { at: string; id: string; scale: VectorPageRecord["scale"] } | null = null;
  for (const row of vectorPages) {
    const job = sealing.get(row.job_id.toLowerCase());
    if (!job?.plan_set_id || !Array.isArray(job.sources)) continue;
    const sameBytes = job.sources.some((entry) => {
      const parsed = sealedSourceSchema.safeParse(entry);
      return (
        parsed.success &&
        parsed.data.kind === "plan" &&
        parsed.data.active &&
        parsed.data.confirmed &&
        parsed.data.plan_set_id === job.plan_set_id &&
        parsed.data.document_id.toLowerCase() === planFileId &&
        parsed.data.content_hash?.toLowerCase() === digest
      );
    });
    if (!sameBytes) continue;
    if (registeredGeometry) {
      const size = z.tuple([z.number().finite(), z.number().finite()]).safeParse(row.size);
      const sameSheet =
        size.success &&
        close(size.data[0], registeredGeometry.width) &&
        close(size.data[1], registeredGeometry.height) &&
        row.rotate === registeredGeometry.rotation;
      if (!sameSheet) continue;
    }
    const scale = VectorPageRecordSchema.shape.scale.safeParse(row.scale);
    if (!scale.success) continue;
    if (!latest || job.created_at > latest.at || (job.created_at === latest.at && row.id > latest.id)) {
      latest = { at: job.created_at, id: row.id, scale: scale.data };
    }
  }
  return latest?.scale ?? null;
}

/**
 * Compute the exact `private.takeoff_plan_trace_item_sent` predicate for a set of candidate items
 * on a target `plan_logical_id`, using the member's session under RLS.
 */
async function readTargetSentItemIds(
  access: AffaireAccess,
  planLogicalId: string,
  candidateItemIds: readonly string[],
  alreadySentItemIds: readonly string[],
): Promise<string[]> {
  const sent = new Set(alreadySentItemIds.map((id) => id.toLowerCase()));
  const unchecked = [...new Set(candidateItemIds.map((id) => id.toLowerCase()))].filter(
    (id) => !sent.has(id),
  );
  if (!unchecked.length) return [...sent].sort();

  const client = clientOf(access);
  const { context, project } = access;

  const liveParts = await readAllRowsInChunks<{ id: string; item_id: string }, unknown>(
    unchecked,
    (ids) =>
      client
        .from("takeoff_item_send_parts" as never)
        .select("id, item_id" as never, { count: "exact" })
        .eq("tenant_id" as never, context.tenantId as never)
        .eq("project_id" as never, project.id as never)
        .eq("plan_logical_id" as never, planLogicalId as never)
        .eq("state" as never, "live" as never)
        .in("item_id" as never, ids as never) as never,
  );
  if (liveParts.error) throw mapSupabaseError(liveParts.error as never, READ_FAILURE);
  for (const part of liveParts.data ?? []) {
    sent.add(part.item_id.toLowerCase());
  }

  const remaining = unchecked.filter((id) => !sent.has(id));
  if (!remaining.length) return [...sent].sort();

  const answers = await readAllRowsInChunks<
    { id: string; item_id: string; job_id: string; reading_revision: number },
    unknown
  >(
    remaining,
    (ids) =>
      client
        .from("takeoff_item_answers" as never)
        .select("id, item_id, job_id, reading_revision" as never, { count: "exact" })
        .eq("tenant_id" as never, context.tenantId as never)
        .eq("project_id" as never, project.id as never)
        .eq("plan_logical_id" as never, planLogicalId as never)
        .eq("comparison_only" as never, false as never)
        .in("item_id" as never, ids as never) as never,
  );
  if (answers.error) throw mapSupabaseError(answers.error as never, READ_FAILURE);

  const latestByItem = new Map<string, { jobId: string; readingRevision: number }>();
  for (const row of answers.data ?? []) {
    const itemId = row.item_id.toLowerCase();
    const known = latestByItem.get(itemId);
    if (!known || row.reading_revision > known.readingRevision) {
      latestByItem.set(itemId, { jobId: row.job_id.toLowerCase(), readingRevision: row.reading_revision });
    }
  }

  const latestJobIds = [...new Set([...latestByItem.values()].map((entry) => entry.jobId))];
  if (!latestJobIds.length) return [...sent].sort();

  const jobs = await readAllRowsInChunks<{ id: string; status: string }, unknown>(
    latestJobIds,
    (ids) =>
      client
        .from("takeoff_jobs")
        .select("id, status", { count: "exact" })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("status", "applied")
        .in("id", ids) as never,
  );
  if (jobs.error) throw mapSupabaseError(jobs.error as never, READ_FAILURE);

  const appliedJobs = new Set((jobs.data ?? []).map((job) => job.id.toLowerCase()));
  for (const [itemId, { jobId }] of latestByItem) {
    if (appliedJobs.has(jobId)) sent.add(itemId);
  }

  return [...sent].sort();
}

/**
 * Preview manual hand traces on `(sourceSha256, sourcePage)` and inspect whether
 * `(targetSha256, targetPage)` is sealed and ready to receive transferred traces.
 */
export async function readPlanTracesRevisionTransfer(
  projectId: string,
  input: PlanTraceRevisionTransferQuery,
): Promise<PlanTraceRevisionTransferPreview> {
  await getAuthenticatedTakeoffContext();
  const parsed = planTraceRevisionTransferQuerySchema.safeParse(input);
  if (!parsed.success) {
    throw unprocessableEntity("Paramètres de report de tracés invalides.", undefined, "VALIDATION_ERROR");
  }
  const access = await requireAffaireAccess(projectId, "read");
  const client = clientOf(access);
  const { context, project } = access;
  const sourceSha256 = parsed.data.sourceSha256.toLowerCase();
  const targetSha256 = parsed.data.targetSha256.toLowerCase();
  const { sourcePage, targetPage, sourceDocumentId, targetDocumentId } = parsed.data;

  const sourcePagesResult = await readAllRows<CountPageRow, unknown>(
    () => {
      let query = client
        .from("takeoff_count_pages" as never)
        .select("id, plan_logical_id, plan_file_id, plan_generation, plan_content_sha256, page" as never, {
          count: "exact",
        })
        .eq("tenant_id" as never, context.tenantId as never)
        .eq("project_id" as never, project.id as never)
        .eq("plan_content_sha256" as never, sourceSha256 as never)
        .eq("page" as never, sourcePage as never);
      if (sourceDocumentId) {
        query = query.eq("plan_logical_id" as never, sourceDocumentId.toLowerCase() as never);
      }
      return query as never;
    },
  );
  if (sourcePagesResult.error) throw mapSupabaseError(sourcePagesResult.error as never, READ_FAILURE);

  const sourceLogicalIds = [
    ...new Set((sourcePagesResult.data ?? []).map((row) => row.plan_logical_id.toLowerCase())),
  ].sort();

  const sourceViews = await Promise.all(
    sourceLogicalIds.map((planLogicalId) =>
      readPlanTraces(project.id, { planLogicalId, planContentSha256: sourceSha256 }),
    ),
  );

  const seenTraceIds = new Set<string>();
  const rawSourceTraces: Array<Omit<PlanTraceRevisionTransferSourceTrace, "itemLabel" | "expectedUnit">> = [];
  for (const view of sourceViews) {
    const pageView = view.pages.find((entry) => entry.page === sourcePage);
    if (!pageView) continue;
    for (const trace of pageView.traces) {
      const key = trace.id.toLowerCase();
      if (seenTraceIds.has(key)) continue;
      seenTraceIds.add(key);
      rawSourceTraces.push({
        id: trace.id,
        itemId: trace.itemId,
        kind: trace.kind,
        origin: trace.origin,
        points: trace.points,
        value: trace.value,
        sourcePageSize: pageView.size,
        sourcePlanLogicalId: view.planLogicalId,
        sourcePlanFileId: pageView.planFileId,
      });
    }
  }

  const [itemLabels, sealedTarget] = await Promise.all([
    readItemLabels(
      access,
      rawSourceTraces.map((trace) => trace.itemId),
    ),
    readSealedTargetCopy(access, targetSha256, targetDocumentId),
  ]);

  const sourceTraces: PlanTraceRevisionTransferSourceTrace[] = rawSourceTraces.map((trace) => {
    const meta = itemLabels.get(trace.itemId.toLowerCase());
    return {
      ...trace,
      itemLabel: meta?.label ?? DEFAULT_ITEM_LABEL,
      expectedUnit: meta?.expectedUnit ?? null,
    };
  });

  if (!sealedTarget) {
    return {
      sourceSha256,
      sourcePage,
      targetSha256,
      targetPage,
      sourceTraces,
      target: null,
    };
  }

  const targetPlanLogicalId = sealedTarget.plan_logical_id.toLowerCase();
  const targetView = await readPlanTraces(project.id, {
    planLogicalId: targetPlanLogicalId,
    planContentSha256: targetSha256,
  });
  const targetPageView = targetView.pages.find((entry) => entry.page === targetPage) ?? null;

  let registeredGeometry = targetPageView?.geometry ?? null;
  if (!registeredGeometry) {
    const { data: countPageRows, error: countPageError } = await client
      .from("takeoff_count_pages" as never)
      .select(
        "id, plan_logical_id, plan_file_id, plan_generation, plan_content_sha256, page, geometry_version, view_box, rotation, user_unit, width, height" as never,
      )
      .eq("tenant_id" as never, context.tenantId as never)
      .eq("project_id" as never, project.id as never)
      .eq("plan_logical_id" as never, targetPlanLogicalId as never)
      .eq("plan_content_sha256" as never, targetSha256 as never)
      .eq("page" as never, targetPage as never)
      .limit(1);
    if (countPageError) throw mapSupabaseError(countPageError as never, READ_FAILURE);
    const existingCountPage = ((countPageRows ?? []) as unknown as CountPageRow[])[0] ?? null;
    registeredGeometry = parseRegisteredGeometry(existingCountPage);
  }

  const targetPlanFileId = sealedTarget.plan_file_id.toLowerCase();
  const [sentItemIds, targetScale] = await Promise.all([
    readTargetSentItemIds(
      access,
      targetPlanLogicalId,
      sourceTraces.map((trace) => trace.itemId),
      targetView.sentItemIds,
    ),
    targetPageView
      ? Promise.resolve(targetPageView.scale)
      : readSealedTargetVectorScale(access, targetPlanFileId, targetSha256, targetPage, registeredGeometry),
  ]);

  const targetHandScale = targetPageView?.handScale
    ? {
        from: targetPageView.handScale.from,
        to: targetPageView.handScale.to,
        length: targetPageView.handScale.length,
        unit: targetPageView.handScale.unit,
      }
    : null;

  return {
    sourceSha256,
    sourcePage,
    targetSha256,
    targetPage,
    sourceTraces,
    target: {
      planLogicalId: targetPlanLogicalId,
      planFileId: targetPlanFileId,
      planGeneration: sealedTarget.plan_generation ?? null,
      planContentSha256: targetSha256,
      page: targetPage,
      seenRevision: targetPageView?.revision ?? 0,
      registeredGeometry,
      scale: targetScale,
      handScale: targetHandScale,
      existingTraces: targetPageView?.traces ?? [],
      sentItemIds,
      edit: targetView.edit,
    },
  };
}

/**
 * Apply confirmed intact projected hand traces to the target sealed copy via
 * `editPlanTraces` (`public.edit_takeoff_plan_traces` RPC), batching cleanly at
 * `PLAN_TRACE_COMMAND_GESTURES` (50) with deterministic per-batch intent keys.
 */
export async function applyPlanTracesRevisionTransfer(
  projectId: string,
  input: unknown,
): Promise<PlanTraceRevisionTransferApplyResult> {
  await getAuthenticatedTakeoffContext();
  const parsed = planTraceRevisionTransferApplySchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues.find((entry) => entry.code === "custom");
    throw unprocessableEntity(
      issue?.message ?? PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_INVALID,
      undefined,
      "TAKEOFF_TRACES_INVALID",
    );
  }

  const { intentKey, target, seenRevision, traces } = parsed.data;
  const batches: Array<typeof traces> = [];
  for (let offset = 0; offset < traces.length; offset += PLAN_TRACE_COMMAND_GESTURES) {
    batches.push(traces.slice(offset, offset + PLAN_TRACE_COMMAND_GESTURES));
  }

  if (seenRevision + batches.length - 1 > 999_999) {
    throw unprocessableEntity(
      PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_INVALID,
      undefined,
      "TAKEOFF_TRACES_INVALID",
    );
  }

  // Round and validate every batch up front so batch 0 never commits if a later batch fails post-rounding validation.
  const preparedCommands: PlanTraceCommand[] = batches.map((batch, index) => {
    const candidate = roundPlanTraceCommand({
      command_version: 1,
      intent_key: deriveTransferBatchIntentKey(intentKey, index),
      page: target,
      seen_revision: seenRevision + index,
      gestures: batch.map((trace) => ({
        type: "add" as const,
        id: trace.id,
        item_id: trace.itemId,
        kind: trace.kind,
        origin: trace.origin,
        points: trace.points,
      })),
    });
    const checked = planTraceCommandSchema.safeParse(candidate);
    if (!checked.success) {
      const issue = checked.error.issues.find((entry) => entry.code === "custom");
      throw unprocessableEntity(
        issue?.message ?? PLAN_TRACE_EDIT_REFUSALS.TAKEOFF_TRACES_INVALID,
        undefined,
        "TAKEOFF_TRACES_INVALID",
      );
    }
    return checked.data;
  });

  let currentRevision = seenRevision;
  let appliedCount = 0;
  let allReplayed = true;

  for (let index = 0; index < preparedCommands.length; index += 1) {
    const command: PlanTraceCommand = {
      ...preparedCommands[index],
      seen_revision: currentRevision,
    };

    // The tracés already on the new copy are shown by this transfer's own preview, confirmed there: no overlap gate here.
    const result = await editPlanTraces(projectId, command, { overlapCheck: false });
    if (result.outcome === "stale") {
      return {
        outcome: "stale",
        revision: result.revision,
        appliedCount,
      };
    }

    if (result.outcome !== "replayed") {
      allReplayed = false;
    }
    currentRevision = result.revision;
    appliedCount += command.gestures.length;
  }

  return {
    outcome: allReplayed ? "replayed" : "applied",
    revision: currentRevision,
    appliedCount,
  };
}
