import { z } from "zod";

import { TAKEOFF_JOB_OPERATOR_STATES, TAKEOFF_PROVIDER_BATCH_STATES } from "@/lib/takeoff/types";
import { takeoffActivityResumeSchema } from "@/lib/takeoff/resume-contracts";
import {
  takeoffResponseCountSchema as count,
  takeoffResponseTimestampSchema as timestamp,
  takeoffResponseUuidSchema as uuid,
} from "@/lib/takeoff/response-contracts";

const outcome = z.enum(["success", "failure", "canceled"]);
const plans = z.array(z.object({ name: z.string(), pages: z.array(z.number().int().positive()) }));

/** A row of the affaire's activity, as GET /api/takeoff/activity-center returns it. */
export const takeoffActivityCenterJobRowSchema = z.object({
  jobId: uuid,
  launchRequestId: uuid.nullable().optional().describe("La demande de lancement dont cette analyse est une unité ; null sans demande."),
  analysisCompletion: z.object({ eventId: uuid.nullable(), outcome, finishedAt: timestamp }).nullable().optional(),
  estimateVersionId: uuid.nullable(),
  versionLabel: z.string(),
  lotLabel: z.string().nullable(),
  planSetLabel: z.string().nullable(),
  levelLabel: z.string(),
  processingStrategy: z.enum(["sync", "batch"]).nullable(),
  providerBatchState: z.enum(TAKEOFF_PROVIDER_BATCH_STATES).nullable(),
  providerBatchUpdatedAt: timestamp.nullable(),
  providerReconcileDueAt: timestamp.nullable().optional(),
  providerReconcileLeaseExpiresAt: timestamp.nullable().optional(),
  statusLabel: z.string(),
  statusRaw: z.string(),
  technicalStatusRaw: z.string(),
  operatorState: z.enum(TAKEOFF_JOB_OPERATOR_STATES).nullable().optional(),
  operatorStateLabel: z.string().nullable().optional(),
  canCancel: z.boolean().optional(),
  canResubmit: z.boolean().optional().describe("Vrai si et seulement si resume.action vaut retry_now."),
  resume: takeoffActivityResumeSchema,
  errorCode: z.string().nullable().describe("Code de diagnostic de l’analyse ; l’écran affiche son motif en français, jamais le code."),
  nextRetryAt: timestamp.nullable(),
  itemCount: count,
  coveragePercent: z.number().min(0).max(100).nullable().describe("Part des lignes liées. Avec view=tracking, seules les lignes importées du DPGF servent au calcul, et null indique leur absence."),
  exceptionCount: count,
  confidenceLabel: z.string(),
  appliedCount: count,
  createdAt: timestamp,
  carriedOverFrom: z.string().nullable(),
  neverApplied: z.boolean(),
  retryCount: count,
  dispatchStatus: z.enum(["started", "queued", "trigger_failed"]).nullable().optional(),
  dispatchOutcome: z.enum(["accepted", "configuration_missing", "http_error", "timeout", "network_error"]).nullable().optional(),
  dispatchCorrelationId: z.string().nullable().optional(),
  dispatchUpdatedAt: timestamp.nullable().optional(),
  plans: plans.optional().describe("Fichiers et pages du périmètre lu avec view=tracking, selon la visibilité de leurs sources."),
  notStarted: z.boolean().optional(),
  model: z.string().nullable().optional(),
  reasoningEffort: z.string().nullable().optional(),
  previousAttempts: z.array(z.object({ jobId: uuid, createdAt: timestamp, statusLabel: z.string() })).optional(),
});

export const takeoffActivityCenterResponseSchema = z.object({
  counters: z.object({ technicalJobs: count, usableJobs: count, blockingExceptionsJobs: count }),
  jobs: z.array(takeoffActivityCenterJobRowSchema),
  analysisCompletions: z.array(z.object({ eventId: uuid, outcome, finishedAt: timestamp, failureReason: z.string().nullable(), plans: plans.optional() })),
  analysisCompletionsHasOlder: z.boolean(),
  pagination: z.object({ limit: z.number().int().min(1), offset: count, total: count }),
  activityMarker: z.string().nullable().optional().describe(
    "Marqueur du métré de l’affaire lu avant cette page (GET /api/takeoff/activity-center/marker) ; nul quand il ne peut pas répondre de l’affaire.",
  ),
});
