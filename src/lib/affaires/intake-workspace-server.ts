import { inScope, policyOf } from "@/lib/auth/role-policy";
import { BRIEF_RETRY_COLUMNS, localBriefRetry } from "./intake-brief-retry";
import { INTAKE_AI_BUDGET_STOP, INTAKE_AI_LEGACY_BUDGET_STOP, INTAKE_AI_COST_ABOVE_HOLD } from "@/lib/affaires/intake-ai-settings";
import { readLaunchConnection } from "@/lib/affaires/intake-payer-server";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { startConcurrentRead } from "@/lib/supabase/concurrent-read";
import { intakeCurrentBriefActive, readIntakeBriefState } from "@/lib/affaires/intake-current-brief-server";
import { cache } from "react";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { internalError, mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { getIntakeAnalysisAvailability } from "@/lib/affaires/intake-decisions";
import {
  buildAffaireIntakeReadinessSnapshot,
  type AffaireIntakeBriefDraft,
  type AffaireIntakeClassificationSource,
  type AffaireIntakeClassificationStatus,
  type AffaireIntakeDocumentKind,
  type AffaireIntakeDocumentPriority,
  type AffaireIntakeDocumentUploadStatus,
  type AffaireIntakeExtractedMetadata,
  type AffaireIntakeReadinessSnapshot,
  type AffaireIntakeWorkspaceMissingPiece,
  briefNotesReceiptSchema,
  type BriefNotesReceipt,
} from "@/lib/affaires/intake";
import { AFFAIRE_ACCESS_PROJECT_COLUMNS, canAccessAffaire, requireAffaireAccess, type AffaireAccessProject } from "@/lib/affaires/access-server";
import { readStandalonePlanRowsByProject, type StandalonePlanRow } from "@/lib/affaires/plan-presence";
import type { DriveProvenance } from "@/lib/affaires/google-drive/contracts";
import { driveProvenance } from "@/lib/affaires/google-drive/store";
import { isRecord } from "@/lib/value-guards";
import {
  type AffaireIntakeDocumentRow,
  areAffaireIntakeDocumentsValidated,
  UPLOAD_SELECT,
  DOCUMENT_SELECT,
  resolveSupabaseQuery,
  normalizeUploadRow,
  normalizeDocumentRow,
} from "@/lib/affaires/intake-rows";
import {
  BRIEF_SELECT,
  normalizeAffaireBriefRow,
  normalizeAffaireBriefDraftFromRows,
  fetchAffaireBriefForProject,
} from "@/lib/affaires/intake-brief-store";
import { getMissingPiecesForProject } from "@/lib/affaires/intake-missing-pieces";
import { intakePlanRevisionHistory, type IntakePlanRevisionImpact, type IntakePlanRevisionNotice } from "@/lib/affaires/intake-plan-revisions";
import { withLegacyIntakePlanIdentities } from "@/lib/affaires/intake-plan-revisions-server";
import { readIntakePlanRevisionImpacts } from "@/lib/affaires/intake-plan-impact-server";

type AuthenticatedContext = Awaited<ReturnType<typeof getAuthenticatedContext>>;

export type AffaireIntakeWorkspace = {
  projectId: string;
  analysisAvailability?: { available: boolean; message: string; provider?: "decisions" | "chatgpt" };
  uploadId: string | null;
  /**
   * Pending classification and brief preparation batches, oldest first. The page keeps reading while one is pending.
   */
  pendingUploadIds?: string[];
  launchRunning?: boolean;
  briefRetry?: { id: string; due: boolean; exhausted: boolean; reason: "temporary" | "expired" | "not_started" };
  briefPreparationDue?: boolean;
  briefOutdated?: boolean;
  briefNotes?: BriefNotesReceipt;
  launchConnectionUnavailable?: boolean;
  launchBudgetNotice?: string;
  canManageDocuments?: boolean;
  pricingEditorId?: string;
  documents: Array<{
    documentId: string;
    fileName: string;
    uploadStatus?: AffaireIntakeDocumentUploadStatus;
    mimeType?: string | null;
    isBeingDeleted?: boolean;
    analysisLaunched?: boolean;
    clientRequest?: boolean;
    readingPending?: boolean;
    transcriptionStatus?: "completed" | "partial" | "failed";
    historicalRetryAvailable?: boolean;
    driveSource?: DriveProvenance;
    sizeBytes?: number;
    contentSha256?: string;
    detectedCategory: AffaireIntakeDocumentKind;
    classificationStatus?: AffaireIntakeClassificationStatus;
    classificationSource?: AffaireIntakeClassificationSource | null;
    manuallyOverriddenAt?: string | null;
    classificationUpdatedAt?: string | null;
    documentPriority?: AffaireIntakeDocumentPriority | null;
    confidence: number;
    extractedMetadata: AffaireIntakeExtractedMetadata;
    planRevisionNotice?: IntakePlanRevisionNotice;
    planRevisionImpacts?: IntakePlanRevisionImpact[];
    issues: string[];
  }>;
  missingPieces: AffaireIntakeWorkspaceMissingPiece[];
  readiness?: AffaireIntakeReadinessSnapshot;
  briefDraft: AffaireIntakeBriefDraft | null;
};

export const fetchAffaireIntakeWorkspace = cache(async (
  projectId: string
): Promise<AffaireIntakeWorkspace> => {
  const { context, project } = await requireAffaireAccess(projectId, "read");
  // The batches still analysed are read before the brief: a run writes the brief, then records its batch's end, so a
  // batch this read sees finished always comes with the brief written before its end.
  const pendingUploadsPromise = startConcurrentRead(readPendingUploads(context.supabase, project.id));
  // The brief is independent of the latest upload and its documents. Keep the
  // original error order by awaiting it later, with early rejections observed.
  const briefPromise = startConcurrentRead(pendingUploadsPromise.catch(() => undefined).then(() => fetchAffaireBriefForProject({
    supabase: context.supabase,
    projectId: project.id,
  })));

  const { data: uploadData, error: uploadError } = await resolveSupabaseQuery<{
    data: unknown;
    error: unknown;
  }>(
    context.supabase
      .from("affaire_intake_uploads")
      .select(UPLOAD_SELECT)
      .eq("project_id", project.id)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle()
  );

  if (uploadError) {
    throw internalError(
      "Impossible de charger le dernier upload intake.",
      uploadError
    );
  }

  const upload = normalizeUploadRow(uploadData);

  if (!upload) {
    const brief = await briefPromise;

    return {
      projectId: project.id,
      uploadId: null,
      pendingUploadIds: (await pendingUploadsPromise).ids,
      documents: [],
      missingPieces: [],
      readiness: buildAffaireIntakeReadinessSnapshot({
        documents: [],
        missingPieces: [],
      }),
      briefDraft: brief?.draft ?? null,
      // An affaire without any upload yet still tells who may add its first pieces.
      canManageDocuments: canAccessAffaire(context, project.user_id, "write"),
    };
  }

  const requestPromise = startConcurrentRead(Promise.resolve(createServiceRoleClient()
    .rpc("read_intake_request_document", { p_project_id: project.id })));
  const canManageDocuments = canAccessAffaire(context, project.user_id, "write");
  const analysisAvailabilityPromise = canManageDocuments
    ? startConcurrentRead(getIntakeAnalysisAvailability(context))
    : undefined;

  const { data: docsData, error: docsError } = await resolveSupabaseQuery<{
    data: unknown[];
    error: unknown;
  }>(
    readAllRows(() => context.supabase
      .from("affaire_intake_documents")
      .select(`${DOCUMENT_SELECT},affaire_intake_document_transcriptions(status,source_sha256)`, { count: "exact" })
      .eq("project_id", project.id)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }))
  );

  if (docsError) {
    throw internalError(
      "Impossible de charger les documents intake.",
      docsError
    );
  }

  const { data: requestId, error: requestError } = await requestPromise;
  if (requestError) throw internalError("Impossible de lire le rôle des pièces.", requestError);
  const transcriptions = new Map<string, { status: "partial" | "completed" | "failed"; hash: string }>();
  for (const row of docsData ?? []) {
    if (!isRecord(row) || typeof row.id !== "string" || !Array.isArray(row.affaire_intake_document_transcriptions)) continue;
    const scan = row.affaire_intake_document_transcriptions[0];
    if (isRecord(scan) && typeof scan.source_sha256 === "string" &&
      (scan.status === "completed" || scan.status === "partial" || scan.status === "failed")) {
      transcriptions.set(row.id, { status: scan.status, hash: scan.source_sha256 });
    }
  }
  const documents = (docsData ?? [])
    .map(normalizeDocumentRow)
    .filter((row): row is AffaireIntakeDocumentRow => row !== null);
  const documentsValidated = areAffaireIntakeDocumentsValidated(documents);
  const hasUploadedDocuments = documents.some(doc => doc.upload_status === "uploaded");
  // Plan presence depends on the documents, but not on the brief.
  const missingPiecesPromise = startConcurrentRead(getMissingPiecesForProject({
    supabase: context.supabase, project, documents,
  }));
  const brief = await briefPromise;
  const active = await intakeCurrentBriefActive(context.supabase);
  const retryCandidates = active ? documents.filter(doc => !doc.deletion_token && !doc.analysis_launch_id &&
    doc.upload_status === "uploaded" && ["queued", "processing"].includes(doc.classification_status) &&
    doc.classification_source !== "manual" && !doc.manually_overridden_at) : [];
  const [closedLots, briefState] = await Promise.all([
    readAllRowsInChunks(retryCandidates.map(doc => doc.upload_id), ids => context.supabase.from("affaire_intake_uploads")
      .select("id", { count: "exact" }).eq("project_id", project.id).in("id", ids)
      .eq("status", "failed").is("launch_read_scans", null).not("completed_at", "is", null)),
    documentsValidated ? readIntakeBriefState(project.id) : "legacy",
  ]);
  if (closedLots.error) throw internalError("Impossible de vérifier les relances du dossier.", closedLots.error);
  const closedIds = new Set(closedLots.data?.map(lot => lot.id));
  const retryableIds = new Set(retryCandidates.filter(doc => closedIds.has(doc.upload_id)).map(doc => doc.id));
  const revisionHistory = intakePlanRevisionHistory(await withLegacyIntakePlanIdentities(context.supabase, documents));
  const documentsById = new Map(documents.map(doc => [doc.id,doc]));
  for (const [id, copies] of revisionHistory.earlierCopies) {
    const notice=revisionHistory.notices.get(id);
    if(!notice)continue;
    const alternatives=[...copies].flatMap(([documentId,revision])=>{
      const source=documentsById.get(documentId);
      return source && documentId!==notice.previousDocumentId ? [{documentId,revision,name:source.file_name,version:source.extracted_metadata.planOrigin?.daluxVersion}] : [];
    });
    if(alternatives.length)notice.previousCopies=alternatives;
  }
  const impacts = await readIntakePlanRevisionImpacts({ context, project }, revisionHistory.earlierCopies).catch((error: unknown) => {
    console.warn("Could not read the takeoff impact of an intake revision", { projectId: project.id, error });
    return null;
  });
  const pendingIds = new Set((await pendingUploadsPromise).ids);
  const workspaceDocuments = documents.map((document) => {
    const scan = transcriptions.get(document.id);
    const hash = document.extracted_metadata.contentReading?.sourceSha256 ?? document.content_sha256;
    return {
      ...(document.id === requestId && !document.deletion_token && { clientRequest: true }),
      ...(scan && (hash ? scan.hash === hash : !document.drive_file_id) && { transcriptionStatus: scan.status }),
      ...(document.analysis_launch_id && !document.analysis_completed_at && pendingIds.has(document.analysis_launch_id) && { readingPending: true }),
      documentId: document.id,
      fileName: document.file_name,
      uploadStatus: document.upload_status,
      mimeType: document.mime_type,
      isBeingDeleted: Boolean(document.deletion_token),
      ...(document.analysis_launch_id ? { analysisLaunched: true } : {}),
      ...(retryableIds.has(document.id) ? { historicalRetryAvailable: true } : {}),
      driveSource: document.drive_file_id ? driveProvenance({ ...document, drive_file_id: document.drive_file_id }) : undefined,
      sizeBytes: document.size_bytes,
      ...(document.storage_path && document.content_sha256 && { contentSha256: document.content_sha256 }),
      detectedCategory: document.document_kind,
      classificationStatus: document.classification_status,
      classificationSource: document.classification_source,
      manuallyOverriddenAt: document.manually_overridden_at,
      classificationUpdatedAt: document.updated_at,
      documentPriority: document.document_priority,
      confidence: document.confidence ?? 0,
      extractedMetadata: document.extracted_metadata,
      planRevisionNotice: revisionHistory.notices.get(document.id),
      planRevisionImpacts: impacts?.get(document.id),
      issues: [
        ...document.issues,
        ...(document.rejection_reason ? [document.rejection_reason] : []),
      ],
    };
  });
  const [missingPieces, analysisAvailability, pendingUploads, publicationDebt] = await Promise.all([
    missingPiecesPromise,
    analysisAvailabilityPromise,
    pendingUploadsPromise,
    context.supabase.from("affaire_intake_uploads").select("id,last_error").eq("project_id", project.id).eq("status", "failed")
      .not("launch_read_scans", "is", null).is("brief_published_revision", null)
      .order("completed_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).limit(1),
  ]);
  if (publicationDebt.error) throw internalError("Impossible de vérifier si le brief doit être actualisé.", publicationDebt.error);

  const briefRetry = canManageDocuments && pendingUploads.launch
    ? await localBriefRetry(pendingUploads.launch, { projectId: project.id, payerId: context.userId, tenantId: context.tenantId })
    : null;
  const briefNotes = briefNotesReceiptSchema.safeParse(brief?.brief.generation_metadata.pricing_notes_receipt).data;
  const stopped = publicationDebt.data[0];
  const connectionUnavailable = stopped?.last_error === "ai_connection_unavailable" ||
    (stopped?.last_error === "connection_unavailable" && (active || Boolean(await readLaunchConnection(stopped.id))));
  return {
    projectId: project.id,
    uploadId: upload.id,
    pendingUploadIds: pendingUploads.ids,
    launchRunning: pendingUploads.launchRunning,
    ...(briefRetry && { briefRetry: { id: briefRetry.id, due: briefRetry.due, exhausted: briefRetry.exhausted, reason: briefRetry.reason } }),
    ...(connectionUnavailable ? { launchConnectionUnavailable: true } : {}),
    ...(stopped?.last_error === INTAKE_AI_BUDGET_STOP || stopped?.last_error === INTAKE_AI_LEGACY_BUDGET_STOP || stopped?.last_error === INTAKE_AI_COST_ABOVE_HOLD
      ? { launchBudgetNotice: stopped.last_error } : {}),
    ...(briefNotes && { briefNotes }),
    ...(brief && (briefState === "required" || !documentsValidated) ? { briefOutdated: true } : {}),
    // Historical uploads keep polling, but the reservation only excludes another explicit launch.
    briefPreparationDue: !pendingUploads.launchRunning && documentsValidated && (hasUploadedDocuments || Boolean(brief)) &&
      (briefState === "required" || publicationDebt.data.length > 0 || (!brief && upload.status === "deposited" && documents.some(doc => doc.upload_status === "uploaded" &&
        (doc.analysis_completed_at || doc.classification_source === "manual" || doc.manually_overridden_at)))),
    analysisAvailability,
    canManageDocuments,
    ...(context.tenantRole && inScope(policyOf(context)[context.tenantRole].edit, project.user_id === context.userId) && { pricingEditorId: context.userId }),
    documents: workspaceDocuments,
    missingPieces,
    readiness: buildStoredDocumentsReadiness(documents, missingPieces),
    briefDraft: brief?.draft ?? null,
  };
});

async function readPendingUploads(supabase: Awaited<ReturnType<typeof requireAffaireAccess>>["context"]["supabase"],
  projectId: string) {
  const { data, error } = await resolveSupabaseQuery<{ data: unknown[] | null; error: unknown }>(
    supabase
      .from("affaire_intake_uploads")
      .select(BRIEF_RETRY_COLUMNS)
      .eq("project_id", projectId)
      .in("status", ["queued", "processing", "launch_queued", "launch_processing"])
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
  );
  if (error) throw internalError("Impossible de lire l’analyse en cours du dossier.", error);
  const ids = (data ?? []).flatMap((row) =>
    isRecord(row) && typeof row.id === "string" ? [row.id] : []);
  const launch = (data ?? []).find(row => isRecord(row) && (row.status === "launch_queued" || row.status === "launch_processing"));
  return { ids, launch, launchRunning: Boolean(launch) };
}

/** Readiness of a dossier from its stored documents; a document whose deletion is reserved no longer counts. */
function buildStoredDocumentsReadiness(
  documents: AffaireIntakeDocumentRow[],
  missingPieces: AffaireIntakeWorkspaceMissingPiece[]
) {
  return buildAffaireIntakeReadinessSnapshot({
    documents: documents.filter((document) => !document.deletion_token).map((document) => ({
      fileName: document.file_name,
      uploadStatus: document.upload_status,
      classificationStatus: document.classification_status,
      detectedCategory: document.document_kind,
      confidence: document.confidence,
      issues: [
        ...document.issues,
        ...(document.rejection_reason ? [document.rejection_reason] : []),
      ],
    })),
    missingPieces,
  });
}

export type AffaireIntakeManagerSignal = {
  briefStatus: AffaireIntakeBriefDraft["status"] | null;
  readiness: Pick<
    AffaireIntakeReadinessSnapshot,
    "reviewDocumentsCount" | "confirmedMissingPiecesCount" | "confirmedCriticalMissingPiecesCount"
  >;
};

const MANAGER_SIGNAL_PLAN_CHECK_CONCURRENCY = 8;

/**
 * What a portfolio screen needs from each affaire's dossier (the brief's status and the readiness counts of
 * fetchAffaireIntakeWorkspace), read for all the affaires at once: one request per table and per chunk of affaires,
 * where calling the workspace reader per affaire costs about eight requests each. Only the bytes behind a plan are
 * still checked affaire by affaire, as the workspace does, and no longer once `deadlineAt` has passed.
 *
 * An affaire the caller may not read, an archived or unknown one, or one whose signals could not be established
 * (in time), is absent from the result: the caller must count it as unqualified, never as ready.
 */
export async function fetchAffaireIntakeManagerSignals(input: {
  context: AuthenticatedContext;
  projectIds: readonly string[];
  deadlineAt?: number;
}): Promise<Map<string, AffaireIntakeManagerSignal>> {
  const { context } = input;
  const { data: projectData, error: projectError } = await readAllRowsInChunks(input.projectIds, (ids) =>
    context.supabase
      .from("estimate_projects")
      .select(AFFAIRE_ACCESS_PROJECT_COLUMNS, { count: "exact" })
      .eq("tenant_id", context.tenantId)
      .in("id", ids));
  if (projectError) throw mapSupabaseError(projectError, "Impossible de charger les affaires.");

  const projects = ((projectData ?? []) as AffaireAccessProject[]).filter((project) =>
    !project.is_archived && canAccessAffaire(context, project.user_id, "read"));
  const readByProject = async (query: Parameters<typeof readAllRowsInChunks<unknown, unknown>>[1], latestFirst = false) => {
    const { data, error } = await readAllRowsInChunks(projects.map((project) => project.id), query, { order: latestFirst
      ? [{ column: "created_at", ascending: false }, { column: "id", ascending: false }]
      : [{ column: "created_at", ascending: true }] });
    if (error) throw internalError("Impossible de charger les dossiers des affaires.", error);
    const rowsByProjectId = new Map<string, unknown[]>();
    for (const row of (data ?? []) as unknown[]) {
      const projectId = isRecord(row) && typeof row.project_id === "string" ? row.project_id : "";
      rowsByProjectId.set(projectId, [...(rowsByProjectId.get(projectId) ?? []), row]);
    }
    return rowsByProjectId;
  };
  const [briefRows, uploadRows, documentRows] = await Promise.all([
    readByProject((ids) => context.supabase.from("affaire_briefs").select(BRIEF_SELECT, { count: "exact" }).in("project_id", ids)),
    // Only the latest upload opens the dossier, as in the workspace: its identity and status are enough.
    readByProject((ids) => context.supabase.from("affaire_intake_uploads")
      .select("id, project_id, status, created_at", { count: "exact" }).in("project_id", ids), true),
    readByProject((ids) => context.supabase.from("affaire_intake_documents").select(DOCUMENT_SELECT, { count: "exact" })
      .in("project_id", ids).is("deleted_at", null)),
  ]);
  const opened = projects.filter((project) => normalizeUploadRow(uploadRows.get(project.id)?.[0]));
  // Access is established above: the server client gives a director the owner's presence boolean. Affaires
  // without a dossier have no missing piece to lift, so their plan files are not read.
  const planRows = opened.length === 0 ? new Map<string, StandalonePlanRow[]>() : await readStandalonePlanRowsByProject({
    supabase: createServiceRoleClient(), tenantId: context.tenantId, projectIds: opened.map((project) => project.id),
  });

  const signals = new Map<string, AffaireIntakeManagerSignal>();
  const readSignal = async (project: AffaireAccessProject) => {
    const briefs = briefRows.get(project.id) ?? [];
    // The workspace reader refuses an affaire with several briefs or one whose draft does not parse.
    if (briefs.length > 1) return;
    const brief = normalizeAffaireBriefRow(briefs[0]);
    const briefStatus = brief ? normalizeAffaireBriefDraftFromRows({ brief, sources: [] }).status : null;
    const documents = !opened.includes(project) ? [] : (documentRows.get(project.id) ?? [])
      .map(normalizeDocumentRow)
      .filter((row): row is AffaireIntakeDocumentRow => row !== null);
    const { reviewDocumentsCount, confirmedMissingPiecesCount, confirmedCriticalMissingPiecesCount } =
      buildStoredDocumentsReadiness(documents, !opened.includes(project) ? [] : await getMissingPiecesForProject({
        supabase: context.supabase, project, documents, standalonePlanRows: planRows.get(project.id) ?? [],
      }));
    signals.set(project.id, { briefStatus,
      readiness: { reviewDocumentsCount, confirmedMissingPiecesCount, confirmedCriticalMissingPiecesCount } });
  };

  // Affaires without a dossier cost no request: qualify them first, then spend the remaining time on the others.
  const queue = [...projects].sort((left, right) => Number(opened.includes(left)) - Number(opened.includes(right)));
  await Promise.all(Array.from({ length: MANAGER_SIGNAL_PLAN_CHECK_CONCURRENCY }, async () => {
    for (let project = queue.shift(); project; project = queue.shift()) {
      if (opened.includes(project) && input.deadlineAt !== undefined && Date.now() > input.deadlineAt) return;
      // One affaire's failure leaves it unqualified without hiding the others.
      await readSignal(project).catch(() => undefined);
    }
  }));
  return signals;
}
