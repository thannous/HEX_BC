import "server-only";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canAccessAffaire, readAffaireRow } from "@/lib/affaires/access-server";
import { documentUseSchema, isAffaireIntakeReanalysisPending } from "@/lib/affaires/intake";
import { isSameIntakePlanGeneration } from "@/lib/affaires/intake-plan-sync";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { readAllRows } from "@/lib/supabase/read-all";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { toPreparationPlanSource, toPreparationIntakeSource, type PreparationPlanFile } from "@/lib/takeoff/preparation-sources";
import type { Json } from "@/types/database";

type Context = AuthenticatedTenantContext;
/** The reads need only a client and a tenant: the server's own client reads them for the automatic start. */
type ReadContext = Pick<AuthenticatedTenantContext, "supabase" | "tenantId">;
export type PreparationRecordRow = {
  revision: number;
  draft: Json;
  confirmed_snapshot: Json | null;
  confirmed_at: string | null;
  confirmed_by: string | null;
};
const PREPARATION_SELECT = "revision, draft, confirmed_snapshot, confirmed_at, confirmed_by";

export function preparationConflict(message: string): never {
  throw new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, message, retryable: false });
}

function throwPreparationDatabaseError(error: { code?: string; message: string }): never {
  if (["42P01", "42703", "PGRST204", "PGRST205"].includes(error.code ?? "")) {
    throw new TakeoffError({
      status: 503, code: TakeoffErrorCode.INTERNAL_ERROR,
      message: "La préparation du métré nécessite la mise à jour de la base de données. Contactez l'administrateur.",
      details: { reason: "PREPARATION_SCHEMA_REQUIRED" },
      retryable: false,
    });
  }
  throw mapSupabaseError({ ...error, code: error.code ?? "UNKNOWN" }, "Impossible d'enregistrer la préparation du métré.");
}

export async function assertPreparationProjectAccess(context: Context, projectId: string, write = false) {
  if (write && context.tenantRole !== "admin" && context.tenantRole !== "engineer") {
    throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, message: "Votre rôle ne permet pas de préparer un métré.", retryable: false });
  }
  // The affaire rule in the mode, refused like a missing affaire, over the row the request's other checks share.
  const { data: project, error } = await readAffaireRow(context.supabase, context.tenantId, projectId);
  if (error) throw new Error("Impossible de vérifier le projet cible.");
  if (!project || project.is_archived || !canAccessAffaire(context, project.user_id, write ? "write" : "read")) {
    throw new Error("Projet cible introuvable ou non autorise.");
  }
}

export async function readPreparationRecord(context: ReadContext, projectId: string): Promise<PreparationRecordRow | null> {
  const { data, error } = await context.supabase.from("takeoff_preparations")
    .select(PREPARATION_SELECT).eq("tenant_id", context.tenantId)
    .eq("project_id", projectId).abortSignal(new AbortController().signal).maybeSingle();
  if (error) throwPreparationDatabaseError(error);
  return data as PreparationRecordRow | null;
}

/** What a dossier document's row records of its stored file: its size and the upload its Storage key names. */
export type PreparationDocumentRow = { size_bytes: number; upload_id: string | null };

/**
 * The dossier's pieces as a preparation names them, with what each document's row records of its stored file: what
 * the sealing of a preparation checks before any download.
 */
export type PreparationSourceRows = {
  sources: TakeoffPreparationSource[];
  documents: ReadonlyMap<string, PreparationDocumentRow>;
  intakeByPlan?: ReadonlyMap<string, string>;
  validatedPlanIds?: string[];
};

export async function readPreparationSources(context: ReadContext, projectId: string): Promise<TakeoffPreparationSource[]> {
  return (await readPreparationSourceRows(context, projectId)).sources;
}

/** Read only the requested plan, including its project membership, even for large dossiers. */
export async function readPreparationPlan(context: ReadContext, projectId: string, documentId: string) {
  const { data: file, error } = await context.supabase.from("plan_files")
    .select("id,plan_set_id,file_name,file_path,file_size_bytes,file_hash,page_count,updated_at,metadata,plan_sets!inner(project_id,tenant_id)")
    .eq("tenant_id", context.tenantId).eq("id", documentId)
    .eq("plan_sets.project_id", projectId).eq("plan_sets.tenant_id", context.tenantId)
    .abortSignal(new AbortController().signal).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de charger le plan du dossier.");
  return file ? { ...toPreparationPlanSource(file as PreparationPlanFile), size: file.file_size_bytes } : null;
}

export async function readPreparationPlanFiles(context: ReadContext, projectId: string): Promise<PreparationPlanFile[]> {
  const { data: sets, error: setError } = await readAllRows(() => context.supabase.from("plan_sets")
    .select("id", { count: "exact" }).eq("tenant_id", context.tenantId).eq("project_id", projectId).order("id").abortSignal(new AbortController().signal));
  if (setError) throw mapSupabaseError(setError, "Impossible de charger les jeux de plans.");
  const planFiles = sets?.length ? await readAllRows(() => context.supabase.from("plan_files")
    .select("id,plan_set_id,file_name,file_path,file_size_bytes,file_hash,page_count,updated_at,metadata", { count: "exact" })
    .eq("tenant_id", context.tenantId).in("plan_set_id", sets.map((set) => set.id)).order("id").abortSignal(new AbortController().signal)) : { data: [], error: null };
  if (planFiles.error) throw mapSupabaseError(planFiles.error, "Impossible de charger les sources du métré.");
  return (planFiles.data ?? []) as PreparationPlanFile[];
}

export async function readPreparationIntakeDocuments(context: ReadContext, projectId: string) {
  const intake = await readAllRows(() => context.supabase.from("affaire_intake_documents")
    .select("id,upload_id,file_name,storage_path,size_bytes,mime_type,document_kind,updated_at,document_use:extracted_metadata->>documentUse,revision:extracted_metadata->revision,drawing_view:extracted_metadata->drawingView,classification_status,classification_source,manually_overridden_at,issues,classified_at,plan_copy_generation,source_provider,drive_file_id", { count: "exact" })
    .eq("tenant_id", context.tenantId).eq("project_id", projectId)
    .eq("upload_status", "uploaded").is("deleted_at", null).is("deletion_token", null)
    .order("id").abortSignal(new AbortController().signal));
  if (intake.error) throw mapSupabaseError(intake.error, "Impossible de charger les pièces de référence du métré.");
  return intake.data ?? [];
}

export async function readPreparationSourceRows(context: ReadContext, projectId: string): Promise<PreparationSourceRows> {
  const plans = await readPreparationPlanFiles(context, projectId);
  const rows = await readPreparationIntakeDocuments(context, projectId);
  const drawings = new Map(rows.filter(doc => doc.document_kind === "plans").map(doc => [doc.id, doc]));
  // Confirming the proposed category leaves drawingView.manual unset. Keep this
  // evidence outside the draft, bound to the current working copy only.
  const validatedPlanIds: string[] = [];
  const intakeByPlan = new Map<string, string>();
  const planSources = plans.map(file => {
    const id = file.metadata?.intake_document_id;
    const piece = typeof id === "string" ? drawings.get(id) : undefined;
    if (piece) intakeByPlan.set(file.id, piece.id);
    if (piece?.classification_status === "classified" && (piece.classification_source === "manual" || piece.manually_overridden_at)
      && !isAffaireIntakeReanalysisPending(piece) && file.metadata?.source === "affaire-intake"
      && !file.metadata.intake_cleanup_pending && isSameIntakePlanGeneration({ metadata: file.metadata }, piece)) {
      validatedPlanIds.push(file.id);
    }
    return toPreparationPlanSource({ ...file, drawingView: piece?.drawing_view });
  });
  // Contextual pieces remain readable in the dossier, outside quantity evidence.
  const documents = rows.filter(doc => doc.document_kind !== "plans" &&
    !(doc.document_kind === "annexes" && documentUseSchema.safeParse(doc.document_use).success))
    .filter((document) => document.document_kind === "dpgf" || document.document_kind === "cctp" || (Boolean(document.storage_path) && document.document_kind !== "plan"));
  return {
    validatedPlanIds,
    intakeByPlan,
    sources: [...planSources, ...documents.map(toPreparationIntakeSource)],
    documents: new Map(documents.map((document) => [document.id, { size_bytes: document.size_bytes, upload_id: document.upload_id ?? null }])),
  };
}

/** The authenticated client only reads: confirmations are server-owned records. */
export async function persistPreparationRecord(input: {
  register?: { entryId: string; expectedAt: string };
  context: Context; projectId: string; expectedRevision: number | null;
  revision: number; draft: Json; snapshot: Json | null; confirmedAt: string | null;
}) {
  const server = createServiceRoleClient();
  if (input.register) {
    if (!input.expectedRevision || input.snapshot || input.confirmedAt) preparationConflict("Vérifiez la préparation du métré.");
    const { error } = await server.rpc("save_register_preparation_draft", {
      p_tenant_id: input.context.tenantId, p_project_id: input.projectId, p_actor: input.context.userId,
      p_entry_id: input.register.entryId, p_expected_at: input.register.expectedAt,
      p_revision: input.expectedRevision, p_draft: input.draft,
    });
    if (error?.message === "AFFAIRE_REGISTER_ANSWER_STALE") preparationConflict("Ce point a changé. Relisez-le avant de transmettre la réponse.");
    if (error?.message === "AFFAIRE_REGISTER_TAKEOFF_STALE") preparationConflict("Le métré a changé. Rouvrez ce contrôle pour le relire.");
    if (error) throwPreparationDatabaseError(error);
    return;
  }
  const row = {
    tenant_id: input.context.tenantId, project_id: input.projectId,
    revision: input.revision, draft: input.draft as NonNullable<Json>, confirmed_snapshot: input.snapshot,
    confirmed_at: input.confirmedAt, confirmed_by: input.confirmedAt ? input.context.userId : null,
    updated_by: input.context.userId,
  };
  const query = input.expectedRevision === null
    ? server.from("takeoff_preparations").insert(row)
    : server.from("takeoff_preparations").update(row)
      .eq("tenant_id", input.context.tenantId).eq("project_id", input.projectId)
      .eq("revision", input.expectedRevision);
  const { data, error } = await query.select(PREPARATION_SELECT).maybeSingle();
  if (error?.code === "23505" || (!error && !data)) {
    preparationConflict("La préparation a changé dans une autre fenêtre. Rechargez-la avant de continuer.");
  }
  if (error) throwPreparationDatabaseError(error);
  return data;
}
