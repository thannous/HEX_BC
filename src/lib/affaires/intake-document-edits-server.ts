import { after } from "next/server";
import { drawingTitleKind } from "./drawing-evidence";
import type { DrawingKind, DrawingView } from "@/lib/takeoff/drawing-view";
import { readEditableIntakeDocument } from "@/lib/affaires/intake-editable-document-server";
import { readAllRows } from "@/lib/supabase/read-all";
import { badRequest, conflict, internalError, notFound } from "@/lib/http/api-response";
import {
  AFFAIRE_INTAKE_BUCKET,
  deriveAffaireIntakeClassificationStatus,
  isAffaireIntakePrimaryEligibleKind,
  isAffaireIntakeAnalysisStale,
  withoutIntakeReservation,
  type AffaireIntakeDocumentKind,
  type DocumentUse,
} from "@/lib/affaires/intake";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import {
  type AffaireIntakeDocumentRow,
  DOCUMENT_SELECT,
  resolveSupabaseQuery,
  normalizeDocumentRow,
  addIssue,
  insertAffaireIntakeEvent,
} from "@/lib/affaires/intake-rows";
import { syncAffaireIntakeDocumentPriorities } from "@/lib/affaires/intake-document-priorities";
import { refreshAffaireIntakeFromActiveDocuments } from "@/lib/affaires/intake-derived-state-server";

// Keep the human category even when a scan has no usable text. Scope each hint to its own page.
async function readMissingViews(context: Awaited<ReturnType<typeof requireAffaireAccess>>["context"],
  document: AffaireIntakeDocumentRow): Promise<DrawingView | null> {
  const previous = document.extracted_metadata.drawingView;
  if (previous?.manual || previous?.suggestions?.length || (previous && previous.kind !== "autre") || !document.storage_path
    || document.mime_type?.split(";")[0].trim().toLowerCase() !== "application/pdf"
    || !document.size_bytes || document.size_bytes > 12 * 1024 * 1024) return null;
  try {
    const { data } = await context.supabase.storage.from(AFFAIRE_INTAKE_BUCKET)
      .download(document.storage_path, {}, { signal: AbortSignal.timeout(1500) });
    if (!data || data.size > 12 * 1024 * 1024) return null;
    const { renderPdfPages } = await import("@/lib/pdf/page-render-server");
    const pdf = await renderPdfPages(await data.arrayBuffer(), {
      pages: Array.from({ length: 12 }, (_, i) => i + 1), image: null, maxTextCharsPerPage: 32000, maxTotalTextChars: 128000,
      textRegion: { x0: 0.6, y0: 0.7, x1: 1, y1: 1, maxChars: 2000 },
      limits: { timeoutMs: 2000, maxHeapMb: 384, maxPages: 12 },
    });
    const pages: NonNullable<DrawingView["suggestions"]> = [];
    for (const page of pdf.pages) {
      if (page.failed || previous?.pages?.some(saved => saved.page === page.page)) continue;
      const kind = drawingTitleKind([page.regionText ?? "", page.text].flatMap(text => text.split(/[\n\r]+/)));
      if (kind) pages.push({ page: page.page, kind });
    }
    return pdf.pageCount ? { ...previous, kind: "autre", suggestions: pages, inspectedPages: pdf.pageCount } : null;
  } catch {
    // The title is optional. No provider, retry or change to the user's choice on failure.
    return null;
  }
}

export async function reclassifyAffaireDocument(input: {
  projectId: string;
  documentId: string;
  category: AffaireIntakeDocumentKind;
  drawingKind?: DrawingKind;
  consultationRules?: boolean;
  documentUse?: DocumentUse;
}, schedulePlanSync: (task: () => Promise<void>) => void = after) {
  const { context, project } = await requireAffaireAccess(input.projectId, "write");

  const document = await readEditableIntakeDocument(context, project.id, input.documentId);
  const staleAnalysis = isAffaireIntakeAnalysisStale({ classificationStatus: document.classification_status, classificationUpdatedAt: document.updated_at });
  if (document.upload_status !== "uploaded" || document.classification_status === "queued" || (document.classification_status === "processing" && !staleAnalysis)) {
    throw conflict("Ce document n’est pas encore disponible pour le classement. Actualisez le dossier.");
  }

  const drawingView = input.category !== "plans" ? null : input.drawingKind
    ? { ...document.extracted_metadata.drawingView, kind: input.drawingKind, manual: true }
    : await readMissingViews(context, document);
  const previous = document.extracted_metadata;
  const documentUse = input.category === "annexes" ? input.documentUse : undefined;
  const consultationRules = input.category === "annexes" && !documentUse ? input.consultationRules
    : previous.consultationRules ? false : undefined;
  const useChanged = documentUse !== previous.documentUse ||
    (consultationRules !== undefined && consultationRules !== Boolean(previous.consultationRules));
  const metadata = { ...previous, ...(drawingView && { drawingView }),
    ...(consultationRules !== undefined && { consultationRules }) };
  if (documentUse) metadata.documentUse = documentUse;
  else delete metadata.documentUse;
  const classificationStatus = deriveAffaireIntakeClassificationStatus({
    documentKind: input.category,
    confidence: input.category === "a_classer" ? 0.4 : 1,
  });

  const beforePayload = {
    document_kind: document.document_kind,
    ...(previous.documentUse && { document_use: previous.documentUse }),
    classification_status: document.classification_status,
    confidence: document.confidence,
  };

  const previousIssues = withoutIntakeReservation(document.issues);
  const confirmsExistingClassification = !useChanged &&
    input.category === document.document_kind &&
    document.classification_status === "classified" &&
    classificationStatus === "classified" &&
    document.classified_at !== null &&
    previousIssues.length === document.issues.length;
  const manuallyOverriddenAt = new Date().toISOString();
  const nextIssues =
    input.category === "a_classer"
      ? addIssue(previousIssues, "Document remis manuellement dans la file à classer.")
      : previousIssues;

  const { data: updatedDocument, error: updateError } = await resolveSupabaseQuery<{
    data: { id: string } | null;
    error: unknown;
  }>(
    context.supabase
      .from("affaire_intake_documents")
      .update({
        document_kind: input.category,
        ...((drawingView || useChanged || consultationRules !== undefined) && { extracted_metadata: metadata }),
        ...(input.category !== document.document_kind ? { document_priority: "secondary" } : {}),
        classification_status: classificationStatus,
        confidence: input.category === "a_classer" ? 0.4 : 1,
        issues: nextIssues,
        classification_source: "manual",
        classified_by: context.userId,
        // A human confirmation keeps the source generation used by plan copies.
        // Its own author and timestamp are recorded independently below and in the audit event.
        classified_at: confirmsExistingClassification ? document.classified_at : manuallyOverriddenAt,
        manually_overridden_at: manuallyOverriddenAt,
      })
      .eq("id", document.id)
      .eq("tenant_id", context.tenantId)
      .eq("project_id", project.id)
      .eq("upload_status", "uploaded")
      .in("classification_status", ["awaiting_launch", "classified", "ambiguous", "failed", "processing"])
      .eq("updated_at", document.updated_at)
      .is("deleted_at", null).is("deletion_token", null)
      .select("id").maybeSingle()
  );

  if (updateError) {
    throw internalError(
      "Impossible de reclasser le document intake.",
      updateError
    );
  }
  if (!updatedDocument) throw conflict("Le document a changé ou n’est plus disponible. Actualisez le dossier.");

  // Replacing a DPGF or CCTP can change which document is primary. A plan
  // confirmation within its own category leaves those priorities alone.
  if (input.category !== "plans" || isAffaireIntakePrimaryEligibleKind(document.document_kind)) {
    await syncAffaireIntakeDocumentPriorities({ supabase: context.supabase, projectId: project.id });
  }

  await insertAffaireIntakeEvent({
    supabase: context.supabase,
    uploadId: document.upload_id,
    documentId: document.id,
    actorUserId: context.userId,
    eventType: "document.reclassified",
    beforePayload,
    afterPayload: {
      ...(drawingView && { drawing_view: drawingView.kind }),
      ...(documentUse && { document_use: documentUse }),
      document_kind: input.category,
      classification_status: classificationStatus,
      classification_source: "manual",
      confidence: input.category === "a_classer" ? 0.4 : 1,
    },
  });

  // Classification before launch records metadata only. In particular it must
  // not fetch the Drive working copy or prepare the brief.
  if (document.classification_status === "awaiting_launch") return { ok: true } as const;

  const dossier = { supabase: context.supabase, project, uploadId: document.upload_id, actorUserId: context.userId };
  if (input.category === "plans") {
    schedulePlanSync(async () => {
      try {
        await refreshAffaireIntakeFromActiveDocuments({ ...dossier, reconcileOnly: true });
      } catch (error) {
        console.error("Affaire intake plan confirmation reconciliation failed", { projectId: project.id, documentId: document.id, error });
      }
    });
  } else {
    await refreshAffaireIntakeFromActiveDocuments({ ...dossier, reuseBriefForConfirmation: confirmsExistingClassification });
  }

  return { ok: true } as const;
}

export async function setAffaireDocumentAsPrimary(input: {
  projectId: string;
  documentId: string;
}) {
  const { context, project } = await requireAffaireAccess(input.projectId, "write");

  const { data, error } = await resolveSupabaseQuery<{
    data: unknown;
    error: unknown;
  }>(
    context.supabase
      .from("affaire_intake_documents")
      .select(DOCUMENT_SELECT)
      .eq("id", input.documentId)
      .is("deleted_at", null).is("deletion_token", null)
      .eq("project_id", project.id)
      .maybeSingle()
  );

  if (error) {
    throw internalError(
      "Impossible de charger le document intake principal.",
      error
    );
  }

  const document = normalizeDocumentRow(data);

  if (!document) {
    throw notFound("Document intake introuvable.");
  }

  if (!isAffaireIntakePrimaryEligibleKind(document.document_kind)) {
    throw badRequest(
      "Seuls les documents DPGF et CCTP peuvent être définis comme principaux."
    );
  }

  const { data: kindDocumentsData, error: kindDocumentsError } =
    await resolveSupabaseQuery<{
      data: unknown[];
      error: unknown;
    }>(
      readAllRows(() => context.supabase
        .from("affaire_intake_documents")
        .select(DOCUMENT_SELECT, { count: "exact" })
        .eq("project_id", project.id)
        .eq("document_kind", document.document_kind)
        .order("created_at", { ascending: true }))
    );

  if (kindDocumentsError) {
    throw internalError(
      "Impossible de charger les documents intake de cette catégorie.",
      kindDocumentsError
    );
  }

  const kindDocuments = (kindDocumentsData ?? [])
    .map(normalizeDocumentRow)
    .filter((row): row is AffaireIntakeDocumentRow => row !== null);
  const previousPrimary =
    kindDocuments.find((row) => row.document_priority === "primary") ?? null;

  if (previousPrimary?.id !== document.id) {
    const { error: demoteError } = await resolveSupabaseQuery<{
      error: unknown;
    }>(
      context.supabase
        .from("affaire_intake_documents")
        .update({
          document_priority: "secondary",
        })
        .eq("project_id", project.id)
        .eq("document_kind", document.document_kind)
        .eq("document_priority", "primary")
    );

    if (demoteError) {
      throw internalError(
        "Impossible de retirer le document principal actuel.",
        demoteError
      );
    }

    const { error: promoteError } = await resolveSupabaseQuery<{
      error: unknown;
    }>(
      context.supabase
        .from("affaire_intake_documents")
        .update({
          document_priority: "primary",
        })
        .eq("id", document.id)
    );

    if (promoteError) {
      throw internalError(
        "Impossible de définir ce document comme principal.",
        promoteError
      );
    }
  }

  await syncAffaireIntakeDocumentPriorities({
    supabase: context.supabase,
    projectId: project.id,
  });

  await insertAffaireIntakeEvent({
    supabase: context.supabase,
    uploadId: document.upload_id,
    documentId: document.id,
    actorUserId: context.userId,
    eventType: "document.priority_changed",
    beforePayload: {
      previous_primary_document_id: previousPrimary?.id ?? null,
      previous_primary_file_name: previousPrimary?.file_name ?? null,
      document_priority: document.document_priority,
    },
    afterPayload: {
      document_kind: document.document_kind,
      document_priority: "primary",
    },
  });

  return {
    ok: true,
    documentPriority: "primary" as const,
  };
}
