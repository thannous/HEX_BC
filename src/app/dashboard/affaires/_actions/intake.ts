"use server";

import { BRIEF_POINT_MAX_LENGTH } from "@/lib/affaires/brief-limits";
import { scopeInstructionSchema } from "@/lib/affaires/scope-instruction";
import { takeoffLaunchPaymentChoiceSchema, type TakeoffPaymentChoice } from "@/lib/takeoff/payment-choice";
import { takeoffPaymentRefusal } from "@/lib/takeoff/action-errors-server";

import { claimAffaireIntakeAnalysisLaunch } from "@/lib/workflows/affaire-intake-lifecycle";
import { BRIEF_RETRY_COLUMNS, localBriefRetry } from "@/lib/affaires/intake-brief-retry";
import { after } from "next/server";
import { createIntakeAiRunner, intakeAiScopeArgs, readIntakeAiBatch, readIntakeAiOptions, resolveIntakeAiSelection, IntakeAiBudgetStopped } from "@/lib/affaires/intake-ai-server";
import { intakeAiChoiceSchema, intakeLaunchPhaseSchema, type IntakeAiChoice, type IntakeLaunchPhase } from "@/lib/affaires/intake-ai-settings";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { buildIntakeAnalysisFeedback, type IntakeAnalysisAttempt } from "@/lib/affaires/intake-analysis-feedback";
import { ApiError, badRequest, internalError, notFound } from "@/lib/http/api-error";
import { answerRefusal } from "@/lib/http/action-refusal";
import { DriveStoreError } from "@/lib/affaires/google-drive/store";
import { isIntakeDecisionsSelected } from "@/lib/affaires/intake-decisions";
import { readAllRowsInChunks } from "@/lib/supabase/read-all";
import { revalidatePath } from "next/cache";
import { briefPlanSelectionSchema } from "@/lib/takeoff/brief-plan-choice";
import { briefTakeoffChoiceSchema } from "@/lib/takeoff/brief-takeoff-framing";
import { z } from "zod";
import { deleteIntakeDocumentCopy } from "@/lib/affaires/intake-document-store";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { planExportOriginSchema } from "@/lib/affaires/plan-export-origin";
import { refreshAffaireIntakeFromActiveDocuments } from "@/lib/affaires/intake-derived-state-server";
import { syncAffaireIntakeDocumentPriorities } from "@/lib/affaires/intake-document-priorities";

import {
  affaireIntakeDocumentKindSchema, isIntakeEmail,
  documentUseSchema,
  BRIEF_REVIEW_SECTIONS, reviewedBriefSectionsSchema,
} from "@/lib/affaires/intake";
import {
  confirmAffaireBrief as confirmAffaireBriefServer,
  readAffaireBriefChoices as readAffaireBriefChoicesServer,
  updateAffaireBrief as updateAffaireBriefServer,
  resolveAffaireBriefPlanGap as resolveAffaireBriefPlanGapServer,
} from "@/lib/affaires/intake-brief-server";
import {
  reclassifyAffaireDocument as reclassifyAffaireDocumentServer,
  setAffaireDocumentAsPrimary as setAffaireDocumentAsPrimaryServer,
} from "@/lib/affaires/intake-document-edits-server";
import {
  processAffaireIntakeAnalysisLaunch,
  retryAffaireDocumentAnalysis as retryAffaireDocumentAnalysisServer,
} from "@/lib/affaires/intake-analysis-server";

import { CLASSIFICATION_BATCH_SIZE } from "@/lib/affaires/document-triage";
import { drawingKindSchema } from "@/lib/takeoff/drawing-view";

const classificationFields = z.object({
  documentUse: documentUseSchema.optional(),
  consultationRules: z.boolean().optional(),
  drawingKind: drawingKindSchema.optional(),
  projectId: z.string().uuid("projectId invalide."),
  documentId: z.string().uuid("documentId invalide."),
  category: affaireIntakeDocumentKindSchema,
});
function validClassification(item: Omit<z.infer<typeof classificationFields>, "projectId">) {
  return (!item.drawingKind || item.category === "plans")
    && (item.consultationRules === undefined || item.category === "annexes")
    && (!item.documentUse || (item.category === "annexes" && !item.consultationRules));
}
const reclassifyAffaireDocumentInputSchema = classificationFields.refine(validClassification);
const classificationBatchSchema = z.strictObject({
  projectId: classificationFields.shape.projectId,
  documents: z.array(classificationFields.omit({ projectId: true }).strict()
    .refine((item) => item.category !== "a_classer" && validClassification(item)))
    .min(1).max(CLASSIFICATION_BATCH_SIZE)
    .refine((items) => new Set(items.map(item => item.documentId.toLowerCase())).size === items.length),
});
const affaireDocumentIdSchema = z.object({
  projectId: z.string().uuid("projectId invalide."),
  documentId: z.string().uuid("documentId invalide."),
});

export type ReclassifyAffaireDocumentInput = z.infer<
  typeof reclassifyAffaireDocumentInputSchema
>;
export type SetAffaireDocumentAsPrimaryInput = z.infer<
  typeof affaireDocumentIdSchema
>;

export async function readPlanExportReceipts(input: { projectId: string; documentId: string }) {
  const { projectId, documentId } = affaireDocumentIdSchema.parse(input);
  const { context } = await requireAffaireAccess(projectId, "read");
  const document = await context.supabase.from("affaire_intake_documents").select("id,upload_status")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("id", documentId)
    .is("deleted_at", null).is("deletion_token", null).maybeSingle();
  if (document.error) throw internalError("Impossible de lire le document.");
  if (!document.data) throw notFound("Document introuvable.");
  // A concurrent delivery may already have left a receipt on the pending reservation.
  // Its provenance becomes visible as soon as the original's bytes are committed.
  if (document.data.upload_status !== "uploaded") return [];
  const { data, error } = await context.supabase.from("affaire_intake_events").select("id,created_at,after_payload")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("document_id", documentId).eq("event_type", "document.rejected")
    .contains("after_payload", { duplicate_plan_export: true }).order("created_at", { ascending: false }).order("id").limit(20);
  if (error) throw internalError("Impossible de lire les dépôts de ce plan.");
  return (data ?? []).flatMap(event => {
    const payload = z.object({ plan_origin: planExportOriginSchema }).safeParse(event.after_payload);
    return payload.success ? [{ id: event.id, date: event.created_at, origin: payload.data.plan_origin }] : [];
  });
}

const updateAffaireBriefInputSchema = z.object({
  projectId: z.string().uuid("projectId invalide."),
  expectedUpdatedAt: z.string().datetime({ offset: true }).optional(),
  projectObject: z.string().trim().min(1, "L’objet de l’étude est requis.").max(400).optional(),
  summary: z.string().trim().min(1, "Le résumé est requis.").max(900).optional(),
  lots: z.array(z.string().trim().min(1).max(160)).max(20).optional(),
  decisionSelection: z.array(z.string().uuid()).optional(),
  scopeInstruction: scopeInstructionSchema.nullish(),
  scope: z.array(z.string().trim().max(BRIEF_POINT_MAX_LENGTH)).max(12).optional(),
  vigilancePoints: z.array(z.string().trim().max(BRIEF_POINT_MAX_LENGTH)).max(12).optional(),
  assumptions: z.array(z.string().trim().max(BRIEF_POINT_MAX_LENGTH)).max(12).optional(),
  missingElements: z.array(z.string().trim().max(BRIEF_POINT_MAX_LENGTH)).max(12).optional(),
});

export type UpdateAffaireBriefInput = z.infer<
  typeof updateAffaireBriefInputSchema
>;

const confirmAffaireBriefInputSchema = z.object({
  framing: z.strictObject({ choice: briefTakeoffChoiceSchema, preparationRevision: z.number().int().positive().nullable() }).optional(),
  reviewedSections: reviewedBriefSectionsSchema.refine(
    sections => sections.length === BRIEF_REVIEW_SECTIONS.length, "Terminez la revue du brief."
  ),
  projectId: z.string().uuid("projectId invalide."),
  expectedUpdatedAt: z.string().datetime({ offset: true }),
  plans: briefPlanSelectionSchema,
  paymentChoice: takeoffLaunchPaymentChoiceSchema.optional(),
  /** The digest of the payer notice the confirmation dialog showed, if it showed one. */
  payerNotice: z.string().regex(/^[0-9a-f]{64}$/, "Mention du forfait invalide.").nullable(),
}).refine((input) => input.plans.length > 0 || input.payerNotice === null, "Aucun forfait pour une confirmation sans analyse.");

export type ConfirmAffaireBriefInput = z.infer<
  typeof confirmAffaireBriefInputSchema
>;

const readAffaireBriefChoicesInputSchema = z.object({
  projectId: z.string().uuid("projectId invalide."),
  paymentChoice: takeoffLaunchPaymentChoiceSchema.optional(),
});

const launchOutcome = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("launched"), batch_id: z.string().uuid(), piece_count: z.number().int().positive() }),
  z.object({ outcome: z.literal("brief_only"), batch_id: z.string().uuid(), piece_count: z.literal(0) }),
  z.object({ outcome: z.literal("already_running"), batch_id: z.string().uuid() }),
  z.object({ outcome: z.literal("nothing_waiting"), batch_id: z.null() }),
  z.object({ outcome: z.literal("needs_validation"), batch_id: z.null() }),
]);

export async function readAffaireIntakeAiOptions(projectId: string) {
  const { context } = await requireAffaireAccess(z.uuid().parse(projectId), "write");
  return readIntakeAiOptions(context);
}

async function startIntakeAiBatch(
  service: ReturnType<typeof createServiceRoleClient>,
  owner: { userId: string; tenantId: string },
  projectId: string,
  choice: IntakeAiChoice,
  retry: boolean,
  phase?: IntakeLaunchPhase,
) {
  const requested = intakeAiChoiceSchema.parse(choice);
  const selection = await resolveIntakeAiSelection(owner, requested);
  const { data, error } = await service.rpc("start_affaire_intake_ai_batch", {
    p_project_id: projectId, p_tenant_id: owner.tenantId, p_payer_id: owner.userId,
    p_selection: { ...selection, ...(phase ? { phase } : {}) }, p_retry: retry,
  });
  if (error) throw internalError("Impossible de réserver les pièces pour l’analyse.", error);
  return data?.[0];
}

export async function launchAffaireIntakeAnalysis(projectId: string, choice: IntakeAiChoice, phase: IntakeLaunchPhase) {
  const requestedPhase = intakeLaunchPhaseSchema.parse(phase);
  const answer = await answerRefusal(async () => {
    const { context, project } = await requireAffaireAccess(z.uuid().parse(projectId), "write");
    const result = launchOutcome.parse(await startIntakeAiBatch(createServiceRoleClient(), context, project.id, choice, false, requestedPhase));
    if (result.outcome === "needs_validation") return { message: "Validez les catégories des pièces avant de préparer le brief." };
    if (result.outcome === "nothing_waiting") return { message: requestedPhase === "brief" ? "Le brief est déjà à jour." : "Aucune pièce à classer." };
    if (result.outcome === "already_running") return { message: "Une analyse du dossier est déjà en cours." };
    after(async () => {
      try {
        await processAffaireIntakeAnalysisLaunch(result.batch_id, null,
          { projectId: project.id, tenantId: context.tenantId, payerId: context.userId });
      }
      catch { console.error("La reprise du lancement intake est nécessaire.", { launchId: result.batch_id }); }
    });
    revalidatePath(`/dashboard/affaires/${project.id}`);
    return { message: null };
  });
  return { message: answer.message };
}

export async function resumeLocalBrief(projectId: string, batchId: string) {
  const answer = await answerRefusal(async () => {
    const { context, project } = await requireAffaireAccess(z.uuid().parse(projectId), "write");
    const scope = { projectId: project.id, tenantId: context.tenantId, payerId: context.userId };
    const { data, error } = await context.supabase.from("affaire_intake_uploads").select(BRIEF_RETRY_COLUMNS)
      .eq("id", z.uuid().parse(batchId)).eq("project_id", project.id).eq("tenant_id", scope.tenantId)
      .eq("created_by", scope.payerId).maybeSingle();
    if (error) throw internalError("Impossible de vérifier la reprise du brief.", error);
    const retry = await localBriefRetry(data, scope, true);
    if (retry?.unavailable) return { message: "Vérifiez la connexion IA et le modèle choisis au lancement du brief." };
    if (!retry?.due) return { message: "Ce brief ne peut pas être repris pour le moment. Actualisez le dossier." };
    if (retry.exhausted) {
      // At the attempt limit the same SQL claim retires the launch under its
      // row lock and returns no work. It needs no provider or new connection.
      await claimAffaireIntakeAnalysisLaunch(createServiceRoleClient(), retry.id, true);
      return { message: null };
    }
    after(async () => {
      try {
        await processAffaireIntakeAnalysisLaunch(retry.id, null, scope, "brief");
      } catch {
        console.error("La reprise du brief a été interrompue.", { launchId: retry.id });
      }
    });
    return { message: null };
  });
  return { message: answer.message };
}

export async function reclassifyAffaireDocument(
  input: ReclassifyAffaireDocumentInput
) {
  const parsed = reclassifyAffaireDocumentInputSchema.parse(input);
  return answerRefusal(async () => {
    const result = await reclassifyAffaireDocumentServer(parsed);

    revalidatePath("/dashboard/affaires");
    revalidatePath(`/dashboard/affaires/${parsed.projectId}`);

    return result;
  });
}

/** One response for the selection. Each item keeps its access check, concurrency guard
 * and audit event. The order matters when two documents could both become primary. */
export async function reclassifyAffaireDocuments(input: z.infer<typeof classificationBatchSchema>) {
  const { projectId, documents } = classificationBatchSchema.parse(input);
  const results: { documentId: string; error: string | null }[] = [];
  // The deferred reconciliation reads all active plans for this one project after
  // the response. A second callback could copy the same Drive file concurrently.
  let scheduled = false;
  function schedulePlanSync(task: () => Promise<void>) {
    if (scheduled) return;
    after(task);
    scheduled = true;
  }
  for (const document of documents) {
    try {
      await reclassifyAffaireDocumentServer({ ...document, projectId }, schedulePlanSync);
      results.push({ documentId: document.documentId, error: null });
    } catch (cause) {
      const error = cause instanceof ApiError && cause.status < 500
        ? cause.message : "Validation non confirmée. Vérifiez le dossier avant de réessayer.";
      results.push({ documentId: document.documentId, error });
    }
  }
  // A denied or wholly unsuccessful selection must not invalidate another project's cache.
  if (results.some(result => result.error === null)) {
    revalidatePath("/dashboard/affaires");
    revalidatePath(`/dashboard/affaires/${projectId}`);
  }
  return results;
}

export async function readAffaireIntakeRetryStatus(projectId: string, batchId: string) {
  const { context, project } = await requireAffaireAccess(z.uuid().parse(projectId), "write");
  const batch = await readIntakeAiBatch(createServiceRoleClient(), z.uuid().parse(batchId),
    { projectId: project.id, tenantId: context.tenantId, payerId: context.userId });
  if (!batch || batch.launch_id) {
    return { finished: true, message: null };
  }
  return { finished: Boolean(batch.finished_at), message: batch.budget_stop_message };
}

type RetryAnalysisInput = { projectId: string; documentIds: string[]; firstAnalysisIds?: string[]; choice: IntakeAiChoice };

export async function retryAffaireDocumentAnalysis(input: RetryAnalysisInput) {
  const answer = await answerRefusal(() => retryAnalysis(input));
  return "ok" in answer ? { message: answer.message, failures: [], analyzedDocumentIds: [], batchId: null } : answer;
}

async function retryAnalysis(input: RetryAnalysisInput) {
  const projectId = z.uuid().parse(input.projectId);
  const documentIds = [...new Set(z.array(z.uuid()).min(1).parse(input.documentIds).map(id => id.toLowerCase()))];
  const firstAnalysisIds = new Set(z.array(z.uuid()).parse(input.firstAnalysisIds ?? []).map(id => id.toLowerCase()));
  const { context, project } = await requireAffaireAccess(projectId, "write");
  const service = createServiceRoleClient();
  const { data: matching, error: documentsError } = await readAllRowsInChunks(documentIds, (chunk) =>
    context.supabase.from("affaire_intake_documents").select("id,file_name,mime_type,source_provider,storage_path", { count: "exact" })
      .eq("tenant_id", context.tenantId).eq("project_id", project.id).in("id", chunk)
      .is("deleted_at", null).is("deletion_token", null));
  if (documentsError) throw internalError("Impossible de lire la sélection à relancer.", documentsError);
  const byId = new Map(matching?.map(document => [document.id, document]));
  const documents = documentIds.map(id => {
    const document = byId.get(id);
    if (!document) throw notFound("Une pièce de la sélection n’est plus disponible. Actualisez le dossier.");
    return document;
  });
  const rulesOnly = input.choice.source === "rules_only" && !isIntakeDecisionsSelected();
  const driveOnly = documents.every(document => document.source_provider === "google_drive" && !document.storage_path);
  if (rulesOnly && !driveOnly && documents.some(doc => !firstAnalysisIds.has(doc.id) && !isIntakeEmail(doc.file_name, doc.mime_type))) {
    throw badRequest("Choisissez une source IA disponible pour relancer l’analyse.");
  }
  const reservation = await startIntakeAiBatch(service, context, project.id, input.choice, true);
  const batchId = z.uuid().parse(reservation?.batch_id);

  const scope = { projectId: project.id, tenantId: context.tenantId, payerId: context.userId };
  const readBatch = async () => {
    const batch = await readIntakeAiBatch(service, batchId, scope);
    if (!batch || batch.launch_id) {
      throw internalError("Impossible de vérifier le lot de relance.");
    }
    if (batch.budget_stop_message) throw new IntakeAiBudgetStopped(batch.budget_stop_message);
    return createIntakeAiRunner(service, batch, null);
  };
  const ai = await readBatch();
  const deferred: (() => Promise<void>)[] = [];
  const attempts: IntakeAnalysisAttempt[] = [];
  const analyzedDocumentIds: string[] = [];
  const selectedForSync = new Set<string>();
  let primaryDemoted = false;
  let uploadId: string | undefined;
  let remaining: string[] = [];
  let stopped = false;
  let budgetMessage: string | undefined;
  for (const [index, document] of documents.entries()) {
    try {
      const result = await retryAffaireDocumentAnalysisServer({
        projectId, documentId: document.id, firstAnalysis: firstAnalysisIds.has(document.id),
        position: { current: index + 1, total: documents.length },
        ai, readAi: readBatch, defer: (effect) => deferred.push(effect),
      });
      if (result.analyzed) {
        if (result.primaryDemoted) primaryDemoted = true;
        uploadId = result.uploadId;
        selectedForSync.add(document.id);
      }
      analyzedDocumentIds.push(document.id);
      attempts.push({ fileName: document.file_name, succeeded: !result.usedFallback && !result.unread,
        manualPreserved: result.preservedManualClassification,
        ...(result.unread ? { reason: "Classement seul. Le contenu reste à analyser." }
          : result.usedFallback ? { reason: result.failure?.message ?? result.warning ?? "L’analyse IA n’a pas abouti." } : {}),
      });
      stopped = result.usedFallback && result.failure?.scope !== "document";
    } catch (error) {
      if (error instanceof IntakeAiBudgetStopped) budgetMessage = error.message;
      attempts.push({ fileName: document.file_name, succeeded: false, manualPreserved: false,
        reason: error instanceof IntakeAiBudgetStopped || (error instanceof ApiError && error.status < 500)
          ? error.message : "Analyse interrompue. Vous pouvez relancer cette pièce." });
      stopped = true;
    }
    if (stopped) {
      remaining = documents.slice(index + 1).map(item => item.file_name);
      break;
    }
  }
  const includesFirstAnalysis = documentIds.some(id => firstAnalysisIds.has(id));
  // A Drive re-read only updates the proposal. Plan copies and DPGF imports have their own confirmation.
  const refreshDossier = Boolean(uploadId && (includesFirstAnalysis || (!driveOnly && !stopped &&
    !documents.every(doc => isIntakeEmail(doc.file_name, doc.mime_type)))));
  const hasDeferred = deferred.length > 0 || refreshDossier || primaryDemoted;
  const finish = async () => {
    const { error } = await service.rpc("finish_affaire_intake_ai_retry", { ...intakeAiScopeArgs(scope), p_batch_id: batchId });
    if (error) console.error("Impossible de clôturer le lot de relance.", { batchId });
  };
  if (hasDeferred) {
    after(async () => {
      // Start every reading while its reservation is fresh. Each effect cleans
      // up its own piece, and the shared ledger fences further paid sends.
      const readings = await Promise.allSettled(deferred.map(async effect => effect()));
      for (const reading of readings) {
        if (reading.status === "rejected") console.error("Impossible de clôturer une transcription de la relance.", { batchId });
      }
      // Changing priority touches updated_at, which fences each reading until it settles.
      if (primaryDemoted) {
        try {
          await syncAffaireIntakeDocumentPriorities({ supabase: context.supabase, projectId: project.id });
        } catch {
          console.error("Impossible de recalculer les priorités après la relance.", { batchId });
        }
      }
      if (refreshDossier && uploadId) {
        try {
          await refreshAffaireIntakeFromActiveDocuments({
            supabase: service, project, uploadId, actorUserId: context.userId,
            ...(includesFirstAnalysis ? { selectedDocumentIds: selectedForSync } : { ai: await readBatch(), retry: true }),
          });
        } catch (error) {
          if (!(error instanceof IntakeAiBudgetStopped)) console.error("Impossible d’actualiser le brief après la relance.", { batchId });
        }
      }
      await finish();
    });
  } else await finish();
  revalidatePath(`/dashboard/affaires/${project.id}`);
  const report = buildIntakeAnalysisFeedback(attempts, remaining);
  return { ...report, message: budgetMessage ? `${report.message} ${budgetMessage}` : report.message,
    batchId: hasDeferred && !budgetMessage ? batchId : null,
    analyzedDocumentIds };
}

export async function setClientRequestDocument(input: {
  projectId: string; expectedId: string | null; documentId: string | null;
}) {
  const { projectId, expectedId, documentId } = z.strictObject({
    projectId: z.uuid(), expectedId: z.uuid().nullable(), documentId: z.uuid().nullable(),
  }).parse(input);
  return answerRefusal(async () => {
    const { context, project } = await requireAffaireAccess(projectId, "write");
    const { data, error } = await createServiceRoleClient().rpc("set_intake_request_document", {
      p_project_id: project.id, p_tenant_id: context.tenantId, p_actor_id: context.userId,
      p_expected_id: expectedId ?? undefined, p_document_id: documentId ?? undefined,
    });
    if (error) throw internalError("Impossible de modifier la demande client.", error);
    if (!data) throw badRequest("Le dossier a changé ou une analyse est en cours. Actualisez le dossier puis réessayez.");
    revalidatePath(`/dashboard/affaires/${project.id}`);
    return { ok: true } as const;
  });
}

export async function setAffaireDocumentAsPrimary(
  input: SetAffaireDocumentAsPrimaryInput
) {
  const parsed = affaireDocumentIdSchema.parse(input);
  return answerRefusal(async () => {
    const result = await setAffaireDocumentAsPrimaryServer(parsed);

    revalidatePath("/dashboard/affaires");
    revalidatePath(`/dashboard/affaires/${parsed.projectId}`);

    return result;
  });
}

export async function deleteAffaireIntakeDocument(input: { projectId: string; documentId: string }) {
  const parsed = affaireDocumentIdSchema.parse(input);
  try {
    return await answerRefusal(() => deleteDocument(parsed));
  } catch (cause) {
    // Its texts say what was removed and how to resume: written for the member, interruptions included.
    if (cause instanceof DriveStoreError) return { ok: false, message: cause.message } as const;
    throw cause;
  }
}

async function deleteDocument(parsed: z.infer<typeof affaireDocumentIdSchema>) {
  const access = await requireAffaireAccess(parsed.projectId, "write");
  const syncPriorities = () => syncAffaireIntakeDocumentPriorities({ supabase: access.context.supabase, projectId: parsed.projectId });
  let result: Awaited<ReturnType<typeof deleteIntakeDocumentCopy>>;
  try {
    // Runs before the tombstone, so a retry completes an interrupted refresh and a replay on an
    // existing tombstone changes nothing, keeping later brief edits and confirmation.
    result = await deleteIntakeDocumentCopy(access, parsed.documentId, async ({ uploadId, wasUploaded }) => {
      await syncPriorities();
      // Only an uploaded piece fed the register, the synced plans and the brief. A deletion
      // retires copies without waiting on Drive for the working copies of other linked plans.
      if (wasUploaded) {
        await refreshAffaireIntakeFromActiveDocuments({ supabase: access.context.supabase, project: access.project,
          uploadId, actorUserId: access.context.userId, readDrive: false });
      }
    });
  } catch (error) {
    // The reservation demoted the piece: a released one must not leave its kind without a principal.
    try {
      await syncPriorities();
    } catch (cause) {
      console.error("Intake priority resync after an interrupted deletion failed", { projectId: parsed.projectId, cause });
    }
    throw error;
  }
  revalidatePath("/dashboard/affaires");
  revalidatePath(`/dashboard/affaires/${parsed.projectId}`, "layout");
  return result;
}

export async function resolveAffaireBriefPlanGap(input: { projectId: string; entryIndex: number; expectedUpdatedAt: string }) {
  const parsed = z.object({
    projectId: z.string().uuid(), entryIndex: z.number().int().min(0).max(11),
    expectedUpdatedAt: z.string().datetime({ offset: true }),
  }).strict().parse(input);
  return answerRefusal(async () => {
    const result = await resolveAffaireBriefPlanGapServer(parsed);
    revalidatePath(`/dashboard/affaires/${parsed.projectId}`);
    return result;
  });
}

export async function updateAffaireBrief(input: UpdateAffaireBriefInput) {
  const parsed = updateAffaireBriefInputSchema.parse(input);
  return answerRefusal(async () => {
    const result = await updateAffaireBriefServer(parsed);

    revalidatePath("/dashboard/affaires");
    revalidatePath(`/dashboard/affaires/${parsed.projectId}`);

    return result;
  });
}

/** The payer notice the brief's confirmation dialog shows, read when it opens; it changes nothing. */
export async function readAffaireBriefChoices(input: { projectId: string; paymentChoice?: TakeoffPaymentChoice }) {
  const parsed = readAffaireBriefChoicesInputSchema.parse(input);
  return answerRefusal(async () => {
    try {
      return await readAffaireBriefChoicesServer(parsed);
    } catch (cause) {
      const refusal = takeoffPaymentRefusal(cause);
      if (!refusal) throw cause;
      return { ok: false, ...refusal } as const;
    }
  });
}

export async function confirmAffaireBrief(input: ConfirmAffaireBriefInput) {
  const parsed = confirmAffaireBriefInputSchema.parse(input);
  if (Boolean(parsed.plans.length) !== Boolean(parsed.framing)) {
    return { ok: false, code: "TAKEOFF_BRIEF_FRAMING_REQUIRED", message: "Validez les objectifs du métré avant de lancer l’analyse.", takeoff: null } as const;
  }
  return answerRefusal(async () => {
    try {
      const result = await confirmAffaireBriefServer(parsed);
      revalidatePath("/dashboard/affaires");
      revalidatePath(`/dashboard/affaires/${parsed.projectId}`);

      return result;
    } catch (cause) {
      const refusal = takeoffPaymentRefusal(cause);
      if (!refusal) throw cause;
      return { ok: false, code: refusal.code, message: refusal.message, takeoff: null, reloadSettings: true } as const;
    }
  });
}
