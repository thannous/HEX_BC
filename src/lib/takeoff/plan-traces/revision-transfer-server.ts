import "server-only";
import { z } from "zod";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { unprocessableEntity } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { readItemLabels } from "@/lib/takeoff/list-item-labels-server";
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
import { closeSize, sealsCopy } from "@/lib/takeoff/plan-traces/sealed-plans";
import { editPlanTraces, readPlanTraces } from "@/lib/takeoff/plan-traces/server";
import { sha256Uuid } from "@/lib/takeoff/sha256";
import { VectorPageRecordSchema, type VectorPageRecord } from "@/lib/takeoff/vectors/persistence";

/**
 * Server read & idempotent write operations for transferring manual plan traces
 * (`takeoff_plan_traces`) from Indice A to Indice B.
 *
 * Every read uses the member's own authenticated session under RLS, and every write
 * delegates exclusively to `editPlanTraces` (`public.edit_takeoff_plan_traces` RPC).
 */

const READ_FAILURE = "Impossible de préparer le report des tracés à la main.";
const DEFAULT_ITEM_LABEL = "Poste sans libellé";

const clientOf = (access: AffaireAccess) => access.context.supabase;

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

/**
 * Derive a deterministic RFC 4122 UUID for batch `batchIndex` of a multi-batch transfer
 * so retrying with the same `intentKey` sends identical batch intent keys.
 */
export function deriveTransferBatchIntentKey(intentKey: string, batchIndex: number): string {
  const normalized = intentKey.toLowerCase();
  if (batchIndex === 0) return normalized;
  return sha256Uuid(`mergeone:plan-traces:revision-transfer:batch:${normalized}:${batchIndex}`);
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

async function readSealedTargetCopy(
  access: AffaireAccess,
  targetSha256: string,
  targetDocumentId?: string,
): Promise<SealedAnswerRow | null> {
  const client = clientOf(access);
  const { context, project } = access;

  let query = client
    .from("takeoff_item_answers")
    .select("id, plan_logical_id, plan_file_id, plan_generation, plan_content_sha256, published_at")
    .eq("tenant_id", context.tenantId)
    .eq("project_id", project.id);
  if (targetDocumentId) query = query.eq("plan_logical_id", targetDocumentId.toLowerCase());
  const { data, error } = await query
    .eq("plan_content_sha256", targetSha256)
    .order("published_at", { ascending: false })
    .order("id", { ascending: true })
    .limit(1);
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  return (data ?? [])[0] ?? null;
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
  const rows = await readAllRows(
    () =>
      client
        .from("takeoff_vector_pages")
        .select(
          "id, job_id, plan_file_id, source_page, rotate:reading->rotate, size:reading->size_pt, scale:reading->scale",
          { count: "exact" },
        )
        .eq("tenant_id", context.tenantId)
        .eq("plan_file_id", planFileId)
        .eq("source_page", page),
  );
  if (rows.error) throw mapSupabaseError(rows.error, READ_FAILURE);
  const vectorPages = rows.data ?? [];
  if (!vectorPages.length) return null;

  const jobIds = [...new Set(vectorPages.map((row) => row.job_id))];
  const jobs = await readAllRowsInChunks(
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
        .in("id", ids),
  );
  if (jobs.error) throw mapSupabaseError(jobs.error, READ_FAILURE);

  const sealing = new Map<string, { plan_set_id: string | null; created_at: string; sources: unknown }>();
  for (const job of jobs.data ?? []) {
    sealing.set(job.id.toLowerCase(), job);
  }

  let latest: { at: string; id: string; scale: VectorPageRecord["scale"] } | null = null;
  for (const row of vectorPages) {
    const job = sealing.get(row.job_id.toLowerCase());
    if (!job || !sealsCopy(job, planFileId, digest)) continue;
    if (registeredGeometry) {
      const size = z.tuple([z.number().finite(), z.number().finite()]).safeParse(row.size);
      const sameSheet =
        size.success &&
        closeSize(size.data[0], registeredGeometry.width) &&
        closeSize(size.data[1], registeredGeometry.height) &&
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

  const liveParts = await readAllRowsInChunks(
    unchecked,
    (ids) =>
      client
        .from("takeoff_item_send_parts")
        .select("id, item_id", { count: "exact" })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("plan_logical_id", planLogicalId)
        .eq("state", "live")
        .in("item_id", ids),
  );
  if (liveParts.error) throw mapSupabaseError(liveParts.error, READ_FAILURE);
  for (const part of liveParts.data ?? []) {
    sent.add(part.item_id.toLowerCase());
  }

  const remaining = unchecked.filter((id) => !sent.has(id));
  if (!remaining.length) return [...sent].sort();

  const answers = await readAllRowsInChunks(
    remaining,
    (ids) =>
      client
        .from("takeoff_item_answers")
        .select("id, item_id, job_id, reading_revision", { count: "exact" })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("plan_logical_id", planLogicalId)
        .eq("comparison_only", false)
        .in("item_id", ids),
  );
  if (answers.error) throw mapSupabaseError(answers.error, READ_FAILURE);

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

  const jobs = await readAllRowsInChunks(
    latestJobIds,
    (ids) =>
      client
        .from("takeoff_jobs")
        .select("id, status", { count: "exact" })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("status", "applied")
        .in("id", ids),
  );
  if (jobs.error) throw mapSupabaseError(jobs.error, READ_FAILURE);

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

  const sourcePagesResult = await readAllRows(
    () => {
      let query = client
        .from("takeoff_count_pages")
        .select("id, plan_logical_id, plan_file_id, plan_generation, plan_content_sha256, page", {
          count: "exact",
        })
        .eq("tenant_id", context.tenantId)
        .eq("project_id", project.id)
        .eq("plan_content_sha256", sourceSha256)
        .eq("page", sourcePage);
      if (sourceDocumentId) {
        query = query.eq("plan_logical_id", sourceDocumentId.toLowerCase());
      }
      return query;
    },
  );
  if (sourcePagesResult.error) throw mapSupabaseError(sourcePagesResult.error, READ_FAILURE);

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
      READ_FAILURE,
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
      .from("takeoff_count_pages")
      .select(
        "id, plan_logical_id, plan_file_id, plan_generation, plan_content_sha256, page, geometry_version, view_box, rotation, user_unit, width, height",
      )
      .eq("tenant_id", context.tenantId)
      .eq("project_id", project.id)
      .eq("plan_logical_id", targetPlanLogicalId)
      .eq("plan_content_sha256", targetSha256)
      .eq("page", targetPage)
      .limit(1);
    if (countPageError) throw mapSupabaseError(countPageError, READ_FAILURE);
    const existingCountPage = (countPageRows ?? [])[0] ?? null;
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

    // The transfer preview classifies same-poste surface overlaps. The RPC enforces their refusal under its page lock.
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
