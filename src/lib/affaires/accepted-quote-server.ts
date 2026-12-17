import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { canWriteAffaireItemList, requireAffaireAccess, type AffaireAccess } from "./access-server";
import { confirmationSchema, frozenQuoteLines, quoteTotal, reviewQuoteScope } from "./accepted-quote";
import { extractQuote } from "./accepted-quote-extraction";
import { hasBilledScopeNote } from "./accepted-quote-notes";
import { AFFAIRE_INTAKE_BUCKET, AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES, isAffaireIntakeStorageKey } from "./intake";
import { readLinkedDriveDocument } from "./google-drive/content";
import { DriveError } from "./google-drive/errors";
import { badRequest, conflict, forbidden, internalError, mapSupabaseError, notFound } from "@/lib/http/api-response";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { createServiceRoleClient } from "@/lib/supabase/service-role";

async function readSource({ context, project }: AffaireAccess, documentId: string) {
  if (!await canWriteAffaireItemList(project.id)) throw forbidden("Vous ne pouvez pas reprendre ce devis.");
  const { data: doc, error } = await context.supabase.from("affaire_intake_documents")
    .select("tenant_id,upload_id,id,file_name,mime_type,size_bytes,storage_path,drive_connection_id,drive_file_id,updated_at,classification_source,manually_overridden_at")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("id", documentId)
    .eq("document_kind", "accepted_quote").eq("classification_status", "classified").eq("upload_status", "uploaded")
    .is("deleted_at", null).is("deletion_token", null).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire la pièce du dossier.");
  if (!doc || (doc.classification_source !== "manual" && !doc.manually_overridden_at)) {
    throw notFound("Validez d’abord la catégorie « Devis accepté » dans le dossier.");
  }
  if (!/\.(pdf|xlsx?)$/i.test(doc.file_name)) throw badRequest("Utilisez un devis PDF ou Excel (.xls ou .xlsx).");
  if (doc.size_bytes <= 0 || doc.size_bytes > AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES) throw badRequest("Taille de fichier non prise en charge.");
  let file: File;
  if (doc.storage_path) {
    const valid = isAffaireIntakeStorageKey(doc.storage_path, {
      tenantId: context.tenantId, projectId: project.id, uploadId: doc.upload_id, documentId: doc.id,
    });
    if (!valid) throw notFound("La copie du devis est indisponible.");
    const stored = await context.supabase.storage.from(AFFAIRE_INTAKE_BUCKET).download(doc.storage_path);
    if (stored.error || stored.data.size !== doc.size_bytes) throw conflict("Impossible de lire la copie complète du devis.");
    file = new File([stored.data], doc.file_name, { type: stored.data.type });
  } else {
    try {
      const { bytes } = await readLinkedDriveDocument(doc);
      file = new File([bytes], doc.file_name, { type: doc.mime_type ?? "" });
    } catch (cause) {
      if (cause instanceof DriveError) throw conflict(cause.message);
      throw cause;
    }
  }
  if (!file.size || file.size > AFFAIRE_INTAKE_MAX_FILE_SIZE_BYTES) throw badRequest("Taille de fichier non prise en charge.");
  const sha256 = createHash("sha256").update(new Uint8Array(await file.arrayBuffer())).digest("hex");
  return { file, sha256, updatedAt: doc.updated_at };
}

export async function readFrozenQuote({ context, project }: AffaireAccess, by: "id" | "document_id", id: string) {
  const { data, error } = await context.supabase.from("affaire_accepted_quotes")
    .select("id,document_id,file_name,confirmed_at,sha256,lines,currency,total_ht_cents")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq(by, id).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de charger le devis repris.");
  if (!data) return null;
  const lines = frozenQuoteLines.safeParse(data.lines);
  if (!lines.success) throw internalError("La référence est illisible.");
  const gross = quoteTotal(lines.data);
  if (gross === null || gross < data.total_ht_cents) throw internalError("Le montant du devis repris est incohérent.");
  // Both gross lines and sold net are immutable. Their exact difference is the confirmed global discount.
  return { ...data, lines: lines.data, discountCents: gross - data.total_ht_cents };
}

export async function prepareQuote(projectId: string, documentId: string) {
  const access = await requireAffaireAccess(projectId, "read");
  const frozen = await readFrozenQuote(access, "document_id", documentId);
  if (frozen) return { project: access.project, frozen, plansEnabled: await isTakeoffEnabled(access.context.tenantId) };
  const { file, sha256, updatedAt } = await readSource(access, documentId);
  const review = await extractQuote(file).catch(() => ({
    rows: [], scope: "Lecture automatique indisponible", unimported: [], totals: {}, notes: [],
  }));
  return { project: access.project, review: { ...review, fileName: file.name, sha256, updatedAt } };
}

export async function confirmQuote(projectId: string, documentId: string, input: unknown) {
  const parsed = confirmationSchema.safeParse(input);
  if (!parsed.success) throw badRequest("Vérifiez les postes et le total HT vendu avant de confirmer.");
  const access = await requireAffaireAccess(projectId, "write");
  const { file, sha256, updatedAt } = await readSource(access, documentId);
  const payload = parsed.data;
  if (sha256 !== payload.sha256 || updatedAt !== payload.updatedAt) {
    throw conflict("Le devis a changé. Rouvrez la pièce pour vérifier la nouvelle version.");
  }
  // Re-read the same hashed document. A stale browser or a stripped payload cannot silently drop a clause.
  const source = await extractQuote(file).catch(() => {
    if (/\.pdf$/i.test(file.name)) throw conflict("Le contrôle du texte du PDF a échoué. Conservez vos corrections et réessayez.");
    return null;
  });
  if (hasBilledScopeNote(source?.notes ?? [], payload.lines)) {
    throw badRequest("Une note de périmètre est reprise dans le total. Rouvrez le devis avant de confirmer.");
  }
  const { pending, reviewed } = reviewQuoteScope(source?.mentions ?? [], payload.lines, payload.decisions ?? []);
  if (pending.length || reviewed.length !== (payload.decisions?.length ?? 0)) {
    throw badRequest("Rapprochez chaque précision du PDF avant de figer la référence.");
  }
  const { error } = await createServiceRoleClient().from("affaire_accepted_quotes").insert({
    project_id: access.project.id, tenant_id: access.context.tenantId, confirmed_by: access.context.userId,
    file_name: file.name, sha256, document_id: documentId, document_updated_at: updatedAt,
    total_ht_cents: payload.totalCents, currency: payload.currency, lines: payload.lines.map((item, i) => ({ ...item, id: randomUUID(),
      ...(i === 0 && reviewed.length ? { scopeReview: reviewed } : {}),
      ...(i === 0 && source?.notes?.length ? { scopeNotes: source.notes } : {}) })),
  });
  if (error?.code === "23505") throw conflict("Ce devis a déjà été repris. Rechargez la page pour consulter la référence.");
  if (error?.code === "23514") throw conflict("La pièce ou vos droits ont changé. Rouvrez le dossier.");
  if (error) throw mapSupabaseError(error, "Impossible de figer la référence.");
}
