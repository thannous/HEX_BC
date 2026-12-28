import { hashIntakeContent, releaseInterruptedAndFindDuplicateIntakeDocument } from "@/lib/affaires/intake-content-identity";
import { AFFAIRE_INTAKE_MAX_BATCH_FILES, AFFAIRE_INTAKE_MAX_BATCH_FILE_BYTES } from "@/lib/affaires/intake-limits";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { planExportOriginSchema, type PlanExportOrigin } from "./plan-export-origin";
import { applyPlanFolderChoices, groupPlanRepresentations } from "./plan-export-inventory";
import { badRequest, conflict, internalError, mapSupabaseError } from "@/lib/http/api-response";
import { validateFileForUpload } from "@/lib/file-validation";
import {
  AFFAIRE_INTAKE_BUCKET,
  AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES,
  AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL,
  AFFAIRE_INTAKE_ALLOWED_EXTENSIONS,
  getAffaireIntakeAllowedMimeTypes,
  isAffaireIntakeCadDocument,
  powerPointFormat,
  buildAffaireIntakeStoragePath,
  createEmptyAffaireIntakeExtractedMetadata,
  inferAffaireIntakeMimeType,
} from "@/lib/affaires/intake";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import type { AffaireAccess } from "@/lib/affaires/access-server";
import { readIntakePdfDeposit } from "@/lib/affaires/intake-plan-revisions-server";
import { isRecord } from "@/lib/value-guards";
import { UPLOAD_SELECT, resolveSupabaseQuery, normalizeUploadRow, insertAffaireIntakeEvent } from "@/lib/affaires/intake-rows";

type UploadCreateResponseFile = {
  documentId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: "uploaded" | "rejected";
  rejectionReason: string | null;
};

export type CreateAffaireIntakeUploadResult = {
  uploadId: string;
  files: UploadCreateResponseFile[];
};

function toSafeMimeType(file: File) {
  if (powerPointFormat(file.name)) return inferAffaireIntakeMimeType(file.name)!;
  if (isAffaireIntakeCadDocument(file.name)) return "application/octet-stream";
  return file.type.trim().toLowerCase() || inferAffaireIntakeMimeType(file.name) || "application/octet-stream";
}

/**
 * What goes to the storage for a deposited file: its bytes under the type the
 * dossier records. The storage reads the type of the body, not the option
 * beside it, and the bucket only takes the types it lists.
 */
function toStoredUpload(file: File): { mimeType: string; body: File } {
  const mimeType = toSafeMimeType(file);
  // The private bucket accepts binary originals. Keep the Office type on the dossier record.
  const type = powerPointFormat(file.name) ? "application/octet-stream" : mimeType;
  return { mimeType, body: file.type === type ? file : new File([file], file.name, { type }) };
}

function collectFilesFromFormData(formData: FormData) {
  const batchEntries = formData.getAll("files");
  const fallback = batchEntries.length === 0 ? formData.get("file") : null;

  return [...batchEntries, ...(fallback ? [fallback] : [])].filter(
    (entry): entry is File => entry instanceof File
  );
}

function validateAffaireIntakeUploadBatch(files: File[]) {
  if (files.length > AFFAIRE_INTAKE_MAX_BATCH_FILES) {
    throw badRequest(
      `Un lot de pièces ne peut pas dépasser ${AFFAIRE_INTAKE_MAX_BATCH_FILES} fichiers.`
    );
  }

  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  if (totalBytes > AFFAIRE_INTAKE_MAX_BATCH_FILE_BYTES) {
    throw badRequest("Le volume cumule du lot intake depasse 100 Mo.");
  }
}

function readPlanOrigins(form: FormData, files: File[]) {
  const entries = form.getAll("planOrigins");
  if (!entries.length) return [];
  const [raw] = entries;
  const invalid = () => badRequest("Les origines des plans doivent correspondre aux fichiers du lot, dans le même ordre.");
  if (entries.length !== 1 || typeof raw !== "string" || raw.length > 100_000) throw invalid();
  let value: unknown;
  try { value = JSON.parse(raw); } catch { throw invalid(); }
  const result = z.array(planExportOriginSchema).length(files.length).safeParse(value);
  if (!result.success) throw invalid();
  const paths = new Set<string>();
  for (const [index, origin] of result.data.entries()) {
    const path = origin.relativePath.normalize("NFC");
    if (path.split("/").at(-1) !== files[index].name.normalize("NFC") || paths.has(path.toLowerCase())
      || origin.importId !== result.data[0].importId || origin.source !== result.data[0].source) throw invalid();
    paths.add(path.toLowerCase());
  }
  const drawings = result.data.map(origin => ({ path: origin.relativePath, ...origin }));
  const groups = groupPlanRepresentations(drawings, new Map(drawings.map(file => [file.path, file])), "deposit");
  const distinct = new Set(drawings.filter(file => file.distinctByFolder).map(file => file.path));
  if (applyPlanFolderChoices(groups, distinct).some(group => group.length > 1)) {
    throw badRequest("Choisissez une représentation par feuille avant le dépôt.");
  }
  return result.data;
}

async function recordRepeatedPlanDelivery(access: AffaireAccess, uploadId: string, documentId: string, planOrigin: PlanExportOrigin, sha: string, reason: string) {
  const { context, project } = access;
  const original = await context.supabase.from("affaire_intake_documents").select("upload_status,extracted_metadata")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("id", documentId)
    .is("deleted_at", null).is("deletion_token", null).maybeSingle();
  if (original.error) throw internalError("Impossible de vérifier le dépôt précédent.");
  const status = original.data?.upload_status;
  if (!original.data || (status !== "pending" && status !== "uploaded")) throw conflict("L’original a changé pendant le dépôt. Réessayez l’import.");
  const facts = original.data.extracted_metadata;
  const first = planExportOriginSchema.safeParse(isRecord(facts) ? facts.planOrigin : undefined);
  const path = planOrigin.relativePath.normalize("NFC").toLowerCase();
  if (first.success && first.data.importId === planOrigin.importId && first.data.source === planOrigin.source
    && first.data.relativePath.normalize("NFC").toLowerCase() === path) return;
  const identity = ["plan-export-receipt-v1", project.id, documentId, sha, planOrigin.importId, planOrigin.source, path];
  const bytes = createHash("sha256").update(JSON.stringify(identity)).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 0x80;
  bytes[8] = (bytes[8] & 63) | 0x80;
  const hex = bytes.toString("hex");
  const receiptId = [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
  await insertAffaireIntakeEvent({ supabase: context.supabase, uploadId, documentId, actorUserId: context.userId,
    eventType: "document.rejected", reason, receiptId,
    afterPayload: { duplicate_plan_export: true, plan_origin: planOrigin, content_sha256: sha, original_status_at_deposit: status } });
}

export async function createAffaireIntakeUpload(
  projectId: string,
  formData: FormData,
  dce?: { id: string; index: number }
): Promise<CreateAffaireIntakeUploadResult> {
  const { context, project } = await requireAffaireAccess(projectId, "write");
  const files = collectFilesFromFormData(formData);

  if (files.length === 0) {
    throw badRequest("Aucun fichier fourni.");
  }
  validateAffaireIntakeUploadBatch(files);
  const planOrigins = readPlanOrigins(formData, files);
  const survey = formData.getAll("bimSurvey");
  const bimSurvey = survey.length > 0;
  if (bimSurvey && (survey.length !== 1 || survey[0] !== "1" || files.length !== 1 || planOrigins.length > 0
    || !/\.csv$/i.test(files[0].name) || toSafeMimeType(files[0]) !== "text/csv")) {
    throw badRequest("Joignez un seul relevé BIM au format CSV.");
  }

  const { data: uploadData, error: uploadError } = await context.supabase
    .from("affaire_intake_uploads")
    .insert({
      project_id: project.id,
      created_by: context.userId,
      status: "deposited",
    })
    .select(UPLOAD_SELECT)
    .single();

  if (uploadError) {
    throw mapSupabaseError(
      uploadError,
      "Impossible d'initialiser l'upload intake."
    );
  }

  const upload = normalizeUploadRow(uploadData);

  if (!upload) {
    throw internalError("L'upload intake retourne une réponse invalide.");
  }

  await insertAffaireIntakeEvent({
    supabase: context.supabase,
    uploadId: upload.id,
    actorUserId: context.userId,
    eventType: "upload.created",
    afterPayload: {
      status: upload.status,
      file_count: files.length,
    },
  });

  const responses: UploadCreateResponseFile[] = [];

  for (const [index, file] of files.entries()) {
    const planOrigin = planOrigins[index];
    const metadata = { ...createEmptyAffaireIntakeExtractedMetadata(), ...(planOrigin && { planOrigin }),
      ...(dce && { dce }) };
    const documentId = randomUUID();
    const { mimeType, body: storedBody } = toStoredUpload(file);
    const storagePath = buildAffaireIntakeStoragePath({
      tenantId: project.tenant_id,
      projectId: project.id,
      uploadId: upload.id,
      documentId,
      fileName: file.name,
    });

    const validation = validateFileForUpload(file, {
      maxFileSizeBytes: AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES,
      maxFileSizeLabel: AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL,
      allowedExtensions: [...AFFAIRE_INTAKE_ALLOWED_EXTENSIONS],
      allowedMimeTypes: [...getAffaireIntakeAllowedMimeTypes(file.name)],
      allowEmptyMimeType: true,
    });

    const contentSha256 = validation.valid ? await hashIntakeContent(file) : null;
    const rejectDuplicate = async (duplicate: { documentId: string; message: string }) => {
      if (planOrigin && contentSha256) await recordRepeatedPlanDelivery({ context, project }, upload.id, duplicate.documentId, planOrigin, contentSha256, duplicate.message);
      responses.push({ documentId: duplicate.documentId, fileName: file.name, mimeType, sizeBytes: file.size,
        status: "rejected", rejectionReason: duplicate.message });
    };
    if (contentSha256) {
      const duplicate = await releaseInterruptedAndFindDuplicateIntakeDocument({ context, project }, contentSha256, file.size);
      if (duplicate) {
        await rejectDuplicate(duplicate);
        continue;
      }
    }

    const { error: insertError } = await resolveSupabaseQuery<{
      error: unknown;
    }>(
      context.supabase
        .from("affaire_intake_documents")
        .insert({
          id: documentId,
          upload_id: upload.id,
          created_by: context.userId,
          storage_path: validation.valid ? storagePath : null,
          file_name: file.name,
          mime_type: mimeType,
          size_bytes: file.size,
          content_sha256: contentSha256,
          upload_status: validation.valid ? "pending" : "rejected",
          rejection_reason: validation.valid ? null : validation.error,
          classification_status: validation.valid ? bimSurvey ? "classified" : "awaiting_launch" : "failed",
          document_kind: bimSurvey ? "annexes" : "a_classer",
          ...(bimSurvey && validation.valid && { classification_source: "manual" }),
          issues: validation.valid ? [] : [validation.error],
          extracted_metadata: metadata,
        })
    );

    if (insertError) {
      // The partial unique index arbitrates two requests that both passed the lookup.
      if (contentSha256 && isRecord(insertError) && insertError.code === "23505") {
        const duplicate = await releaseInterruptedAndFindDuplicateIntakeDocument({ context, project }, contentSha256, file.size);
        if (duplicate) {
          await rejectDuplicate(duplicate);
          continue;
        }
      }
      throw internalError(
        "Impossible d'enregistrer le document intake.",
        insertError
      );
    }

    if (!validation.valid) {
      await insertAffaireIntakeEvent({
        supabase: context.supabase,
        uploadId: upload.id,
        documentId,
        actorUserId: context.userId,
        eventType: "document.rejected",
        reason: validation.error,
      });

      responses.push({
        documentId,
        fileName: file.name,
        mimeType,
        sizeBytes: file.size,
        status: "rejected",
        rejectionReason: validation.error,
      });
      continue;
    }

    const [{ error: storageError }, pdfDeposit] = await Promise.all([
      context.supabase.storage.from(AFFAIRE_INTAKE_BUCKET).upload(storagePath, storedBody, {
        contentType: storedBody.type,
        upsert: false,
      }),
      mimeType === "application/pdf" ? readIntakePdfDeposit(file) : undefined,
    ]);

    if (storageError) {
      const { error: rejectError } = await resolveSupabaseQuery<{
        error: unknown;
      }>(
        context.supabase
          .from("affaire_intake_documents")
          .update({
            upload_status: "rejected",
            rejection_reason: "Impossible de téléverser le fichier dans le storage.",
            classification_status: "failed",
            issues: ["Impossible de téléverser le fichier dans le storage."],
          })
          .eq("id", documentId)
      );

      if (rejectError) {
        console.error("Failed to mark intake document as rejected after storage failure", {
          documentId,
          error: rejectError,
        });
      }

      await insertAffaireIntakeEvent({
        supabase: context.supabase,
        uploadId: upload.id,
        documentId,
        actorUserId: context.userId,
        eventType: "document.rejected",
        reason: "Impossible de téléverser le fichier dans le storage.",
      });

      responses.push({
        documentId,
        fileName: file.name,
        mimeType,
        sizeBytes: file.size,
        status: "rejected",
        rejectionReason: "Impossible de téléverser le fichier dans le storage.",
      });
      continue;
    }

    const { error: uploadedError } = await resolveSupabaseQuery<{
      error: unknown;
    }>(
      context.supabase
        .from("affaire_intake_documents")
        .update({
          upload_status: "uploaded",
          ...(pdfDeposit && { extracted_metadata: { ...metadata, ...pdfDeposit } }),
        })
        .eq("id", documentId)
        .eq("upload_status", "pending")
        .select("id")
        .single()
    );

    if (uploadedError) {
      throw internalError(
        "Impossible de finaliser le document intake televerse.",
        uploadedError
      );
    }

    await insertAffaireIntakeEvent({
      supabase: context.supabase,
      uploadId: upload.id,
      documentId,
      actorUserId: context.userId,
      eventType: "document.uploaded",
      afterPayload: {
        file_name: file.name,
        mime_type: mimeType,
        size_bytes: file.size,
        ...(planOrigin && { plan_origin: planOrigin }),
      },
    });

    responses.push({
      documentId,
      fileName: file.name,
      mimeType,
      sizeBytes: file.size,
      status: "uploaded",
      rejectionReason: null,
    });
  }

  return {
    uploadId: upload.id,
    files: responses,
  };
}

export const __securityTesting__ = {
  validateAffaireIntakeUploadBatch,
  toStoredUpload,
};
