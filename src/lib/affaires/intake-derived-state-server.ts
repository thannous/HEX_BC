import type { IntakeAiRunner } from "@/lib/affaires/intake-ai-server";
import type { IntakeAiReceipt } from "@/lib/affaires/intake-ai-settings";
import { readIntakeBriefState } from "@/lib/affaires/intake-current-brief-server";
import { z } from "zod";
import { briefDecisionSchema } from "./brief-decisions";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { IntakePayerAccessLost, requireIntakePayerRight } from "@/lib/affaires/intake-payer-server";
import { readAllRows } from "@/lib/supabase/read-all";
import { internalError, mapSupabaseError } from "@/lib/http/api-response";
import type { ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import * as durableIntake from "@/lib/workflows/affaire-intake-lifecycle";
import { affaireIntakeDocumentKindSchema, buildAffaireIntakeMissingPieces, normalizeAffaireIntakeExtractedMetadata, isAffaireIntakeReanalysisPending } from "@/lib/affaires/intake";
import { requireAffaireAccess, type AffaireAccessProject } from "@/lib/affaires/access-server";
import { syncTakeoffPlanSetFromAffaireIntake } from "@/lib/affaires/intake-plan-sync";
import { readLinkedDriveDocument } from "@/lib/affaires/google-drive/content";
import { syncAffaireRegisterMissingPieces, syncAffairePlanGap } from "@/lib/affaires/register-sync-server";
import {
  type AffaireIntakeDocumentRow,
  type AffaireIntakeSupabaseClient,
  DOCUMENT_SELECT,
  resolveSupabaseQuery,
  getAffaireIntakeSelectTable,
  normalizeDocumentRow,
} from "@/lib/affaires/intake-rows";
import { generateAffaireBriefDraft } from "@/lib/affaires/intake-brief-generation";
import { fetchAffaireBriefForProject, persistAffaireBriefDraft } from "@/lib/affaires/intake-brief-store";
// An effective deposit can enroll a historical affaire while its edit prepares a prompt.
class IntakeBriefNeedsLaunch extends Error {}

const briefInputsSchema = z.object({
  revision: z.string().min(1),
  brief_updated_at: z.string().nullable(),
  register_decisions: z.array(briefDecisionSchema).optional(),
  pricing_notes: z.string().max(20_000).optional(),
  pricing_notes_revision: z.string().uuid().optional(),
  project: z.object({ id: z.string(), name: z.string(), reference: z.string().nullable(), client_name: z.string().nullable(), user_id: z.string() }),
  missing_piece_codes: z.array(z.string()),
  documents: z.array(z.object({
    id: z.string(), file_name: z.string(), document_kind: affaireIntakeDocumentKindSchema, confidence: z.number().nullable(),
    issues: z.array(z.string()), extracted_metadata: z.unknown().transform(normalizeAffaireIntakeExtractedMetadata),
  })),
});

export async function refreshAffaireBriefFromDocuments(input: {
  supabase: AffaireIntakeSupabaseClient;
  project: AffaireAccessProject;
  uploadId: string;
  documents: AffaireIntakeDocumentRow[];
  actorUserId?: string | null;
  claim?: durableIntake.AffaireIntakeClaim;
  briefOnly?: boolean;
  renewLease?: () => Promise<void>;
  aiOwner?: ChatGptOwner | null;
  /** Supplied only by a worker or action holding an explicit AI batch. Historical callers use the plan, if it is the profile's default. */
  ai?: IntakeAiRunner;
  /** A retry offers analysis proposals. Preserve published and manually edited briefs. */
  retry?: boolean;
  /** False when the caller must not wait on Drive (a deletion only retires copies). */
  readDrive?: boolean;
  selectedDocumentIds?: ReadonlySet<string>;
  /** Synchronize working copies and gaps without regenerating or publishing the brief. */
  reconcileOnly?: boolean;
  /** A provenance-only confirmation can keep an up-to-date brief after reconciliation. */
  reuseBriefForConfirmation?: boolean;
}) {
  const service = createServiceRoleClient();
  const actor = input.actorUserId ? { userId: input.actorUserId, tenantId: input.project.tenant_id } : null;
  const checkRight = input.renewLease ?? (() => requireIntakePayerRight(actor, input.project.id, service));
  if (input.retry) {
    const existing = await fetchAffaireBriefForProject({ supabase: input.supabase, projectId: input.project.id });
    if (existing) return existing.draft;
  }
  const uploadedDocuments = input.documents.filter(
    (document) => document.upload_status === "uploaded" && document.classification_status !== "awaiting_launch"
  );

  // Before the missing pieces: a Drive plan counts once its métré working copy exists.
  let planSync: Awaited<ReturnType<typeof syncTakeoffPlanSetFromAffaireIntake>> | null = null;
  try {
    if (!input.briefOnly) planSync = await syncTakeoffPlanSetFromAffaireIntake({
      supabase: input.supabase as never,
      project: {
        id: input.project.id,
        tenant_id: input.project.tenant_id,
      },
      documents: input.documents,
      selectedDocumentIds: input.selectedDocumentIds,
      readDriveDocument: input.readDrive === false ? undefined : readLinkedDriveDocument,
      beforeDriveRead: checkRight,
    });
  } catch (error) {
    if (error instanceof durableIntake.AffaireIntakeLeaseUnavailableError || error instanceof IntakePayerAccessLost) throw error;
    console.error("Affaire intake takeoff sync failed", {
      uploadId: input.uploadId,
      projectId: input.project.id,
      error,
    });
  }

  // This single statement is the snapshot for the prompt, the fallback and the CAS.
  const { data, error } = await service.rpc("read_affaire_intake_brief_inputs", { p_project_id: input.project.id });
  if (error) throw internalError("Impossible de lire les entrées du brief.", error);
  const snapshot = briefInputsSchema.parse(data);
  const project = { ...input.project, ...snapshot.project };
  // The SQL snapshot inventories each kind independently, including plan copies.
  // Apply the same price-schedule rule as the dossier before publishing any gap.
  const absent = new Set(snapshot.missing_piece_codes);
  const missingPieces = buildAffaireIntakeMissingPieces([]).filter(piece =>
    absent.has(piece.code) && (piece.code !== "missing_bpu_dqe" || absent.has("missing_dpgf")));

  const syncGaps = async () => {
    await syncAffaireRegisterMissingPieces({ supabase: input.supabase as never, project, missingPieces, actorUserId: input.actorUserId });
    await syncAffairePlanGap({ projectId: project.id, actorUserId: input.actorUserId });
  };
  if (input.reconcileOnly) return syncGaps();

  // On an enrolled affaire only an explicit launch publishes.
  const guardedEdit = !input.claim?.launch;
  const needsLaunch = async () => guardedEdit && await readIntakeBriefState(project.id, service) !== "legacy";
  if ((guardedEdit && (snapshot.pricing_notes || snapshot.register_decisions)) || await needsLaunch()) return syncGaps();

  if (input.reuseBriefForConfirmation && planSync?.syncedDocumentCount === 0 && planSync.removedDocumentCount === 0 &&
      !missingPieces.some((piece) => piece.code === "missing_plans")) {
    const existing = await fetchAffaireBriefForProject({ supabase: input.supabase, projectId: input.project.id });
    const generatedAt = Date.parse(existing?.draft.lastGeneratedAt ?? "");
    const current = Number.isFinite(generatedAt) && uploadedDocuments.every((document) => {
      const classifiedAt = Date.parse(document.classified_at ?? document.updated_at);
      return !["queued", "processing"].includes(document.classification_status) &&
        !isAffaireIntakeReanalysisPending(document) && Number.isFinite(classifiedAt) && classifiedAt <= generatedAt;
    });
    if (existing && current) {
      await syncGaps();
      return existing.draft;
    }
  }

  const existing = await fetchAffaireBriefForProject({ supabase: input.supabase, projectId: project.id });
  // Another lot may have published while a historical worker was interrupted.
  // A current receipt lets that worker finish without replacing the newer publication.
  let published = existing?.draft ?? null;
  if (input.retry && existing) return syncGaps();
  const current = existing?.brief.generation_metadata.input_revision === snapshot.revision;
  let resume = current && Boolean(input.claim) && !input.claim?.launch;
  if (input.claim?.launch && input.claim.attemptCount > 1 && current && existing?.brief.upload_id === input.uploadId) {
    const receipt = await service.from("affaire_intake_uploads").select("brief_published_revision").eq("id", input.uploadId).single();
    if (receipt.error) throw internalError("Impossible de lire le reçu de publication.", receipt.error);
    resume = receipt.data.brief_published_revision === snapshot.revision;
  }
  if (!resume) {
    // Check at the transport boundary and again before saving a historical edit.
    const mayGenerate = guardedEdit ? async () => {
      await checkRight();
      if (await needsLaunch()) throw new IntakeBriefNeedsLaunch();
    } : checkRight;
    let draft;
    let notesAnalyzed = false;
    let aiReceipt: IntakeAiReceipt | undefined;
    try {
      draft = snapshot.documents.length ? await generateAffaireBriefDraft({
        project, uploadId: input.uploadId, documents: snapshot.documents, missingPieces,
        editedLots: existing?.brief.generation_metadata.lots_edited === true ? existing.draft.lots : undefined,
        decisions: snapshot.register_decisions, previous: existing?.draft,
        pricingNotes: snapshot.pricing_notes,
        onPricingNotesAnalyzed: () => { notesAnalyzed = true; },
        renewLease: mayGenerate, aiOwner: input.claim ? input.aiOwner : actor,
        ai: input.ai, onReceipt: (receipt) => { aiReceipt = receipt; },
      }) : null;
      await mayGenerate();
    } catch (error) {
      if (error instanceof IntakeBriefNeedsLaunch) return syncGaps();
      throw error;
    }
    published = await persistAffaireBriefDraft({
      ...input, service, project, draft, existing, aiReceipt, expectedRevision: snapshot.revision,
      ...(snapshot.pricing_notes && snapshot.pricing_notes_revision && {
        briefNotes: { revision: snapshot.pricing_notes_revision, analyzed: notesAnalyzed },
      }),
      expectedBriefUpdatedAt: snapshot.brief_updated_at, leaseToken: input.claim?.leaseToken ?? null,
    });
  }
  await syncAffaireRegisterMissingPieces({ supabase: input.supabase as never, project, missingPieces, actorUserId: input.actorUserId });
  await syncAffairePlanGap({ projectId: project.id, actorUserId: input.actorUserId });
  return published;
}

// A whole-dossier launch covers every plan. A targeted classification leaves
// its upload deposited, so remember its scope across later manual corrections.
async function readPlanSyncScope(supabase: Awaited<ReturnType<typeof requireAffaireAccess>>["context"]["supabase"], projectId: string) {
  const { data, error } = await supabase.from("affaire_intake_uploads").select("id")
    .eq("project_id", projectId).neq("status", "deposited").limit(1);
  if (error) throw mapSupabaseError(error, "Impossible de vérifier les analyses du dossier.");
  if (data.length > 0) return undefined;
  const events = await readAllRows(() => supabase.from("affaire_intake_events")
    .select("id,document_id", { count: "exact" })
    .eq("project_id", projectId).in("event_type", ["document.classified", "document.classification_failed"])
    .contains("before_payload", { classification_status: "awaiting_launch" }));
  if (events.error) throw mapSupabaseError(events.error, "Impossible de vérifier les pièces analysées.");
  return new Set((events.data ?? []).flatMap(event => event.document_id ? [event.document_id] : []));
}

/** Reconcile system gaps after a plan file has been uploaded or removed. */
export async function reconcileAffairePlanPresence(projectId: string) {
  const { context, project } = await requireAffaireAccess(projectId, "write");
  // Opening the dossier also calls this route. A hand-classified first deposit
  // must not fetch its Drive working copy in the background before the press.
  const selectedDocumentIds = await readPlanSyncScope(context.supabase, project.id);
  if (selectedDocumentIds?.size === 0) return { changed: false };

  // Revisit unfinished intake-to-plan copies before reconciling the plan gap.
  // Other document categories are deliberately outside this operation.
  const { data, error } = await readAllRows(() => getAffaireIntakeSelectTable(context.supabase, "affaire_intake_documents")
    .select(DOCUMENT_SELECT as never, { count: "exact" })
    .eq("project_id", project.id).eq("tenant_id", context.tenantId)
    .is("deleted_at", null).is("deletion_token", null));
  if (error) throw internalError("Impossible de charger les pièces du dossier.", error);
  const documents = (data ?? []).map(normalizeDocumentRow)
    .filter((row): row is AffaireIntakeDocumentRow => row !== null);
  let planCopiesChanged = false;
  try {
    const planSync = await syncTakeoffPlanSetFromAffaireIntake({
      supabase: context.supabase as never,
      project: { id: project.id, tenant_id: project.tenant_id },
      documents,
      selectedDocumentIds,
      readDriveDocument: readLinkedDriveDocument,
    });
    planCopiesChanged = planSync.syncedDocumentCount > 0 || planSync.removedDocumentCount > 0;
  } catch (error) {
    await syncAffairePlanGap({ projectId: project.id, actorUserId: context.userId });
    throw error;
  }
  const changed = await syncAffairePlanGap({ projectId: project.id, actorUserId: context.userId });
  return { changed: changed || planCopiesChanged };
}

// After a reclassification or a deletion, the register's missing pieces, the synced
// plans and the current brief follow the remaining active pieces.
export async function refreshAffaireIntakeFromActiveDocuments(input: {
  supabase: Awaited<ReturnType<typeof requireAffaireAccess>>["context"]["supabase"];
  project: AffaireAccessProject;
  uploadId: string;
  actorUserId: string;
  readDrive?: boolean;
  selectedDocumentIds?: ReadonlySet<string>;
  reconcileOnly?: boolean;
  reuseBriefForConfirmation?: boolean;
  ai?: IntakeAiRunner;
  retry?: boolean;
}) {
  // Further edits to a hand-classified first deposit also stay metadata-only
  // until a member presses. A legacy upload already carries its analysis request.
  const selectedDocumentIds = input.selectedDocumentIds ?? await readPlanSyncScope(input.supabase, input.project.id);
  if (selectedDocumentIds?.size === 0) return;
  const { data, error } = await resolveSupabaseQuery<{
    data: unknown[];
    error: unknown;
  }>(
    readAllRows(() => getAffaireIntakeSelectTable(input.supabase, "affaire_intake_documents")
      .select(DOCUMENT_SELECT as never, { count: "exact" })
      .eq("project_id", input.project.id).is("deleted_at", null).is("deletion_token", null)
      .order("created_at", { ascending: true }).order("id", { ascending: true }))
  );

  if (error) {
    throw internalError("Impossible de recharger les documents intake.", error);
  }

  const documents = (data ?? [])
    .map(normalizeDocumentRow)
    .filter((row): row is AffaireIntakeDocumentRow => row !== null);

  await refreshAffaireBriefFromDocuments({
    supabase: input.supabase,
    project: input.project,
    uploadId: input.uploadId,
    documents,
    actorUserId: input.actorUserId,
    readDrive: input.readDrive,
    selectedDocumentIds,
    reconcileOnly: Boolean(selectedDocumentIds) || input.reconcileOnly,
    reuseBriefForConfirmation: input.reuseBriefForConfirmation, ai: input.ai, retry: input.retry,
  });
}
