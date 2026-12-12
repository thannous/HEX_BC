import "server-only";

import { requireAffaireAccess } from "./access-server";
import { affaireIntakeExtractedMetadataSchema, getAffaireIntakeFileExtension } from "./intake";
import { readAffaireDocumentPreview } from "./intake-document-preview";
import type { IfcChoice, IfcSelection } from "@/lib/cad/ifc-selection";
import { badRequest, conflict, internalError, notFound } from "@/lib/http/api-response";
import { sha256Hex } from "@/lib/takeoff/sha256";

type Change = { updatedAt: string; selection: IfcSelection };
const changed = "La maquette ou son classement a changé. Rouvrez la pièce pour vérifier les réseaux.";

/** The same document and rights as the preview. Only an explicit save writes metadata. */
export async function documentIfcChoice(
  projectId: string, documentId: string, change?: Change, signal?: AbortSignal,
): Promise<IfcChoice> {
  const { context, project } = await requireAffaireAccess(projectId, change ? "write" : "read");
  const { data: doc, error } = await context.supabase.from("affaire_intake_documents")
    .select("file_name,content_sha256,drive_file_id,classification_status,extracted_metadata,updated_at")
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("id", documentId)
    .eq("upload_status", "uploaded").is("deleted_at", null).is("deletion_token", null)
    .maybeSingle();
  if (error) throw internalError("Impossible de lire le choix des réseaux.", error);
  if (!doc) throw notFound("Cette pièce n’est plus disponible.");
  if (getAffaireIntakeFileExtension(doc.file_name) !== "ifc") throw badRequest("Choisissez une maquette IFC.");
  const metadata = affaireIntakeExtractedMetadataSchema.safeParse(doc.extracted_metadata);
  if (!metadata.success) throw conflict("Les métadonnées de la maquette ne permettent pas de vérifier le choix.");
  if (!change) return { updatedAt: doc.updated_at, selection: metadata.data.ifcSelection ?? null };

  if (doc.updated_at !== change.updatedAt) throw conflict(changed);
  if (["queued", "processing"].includes(doc.classification_status))
    throw conflict("La maquette est en cours de classement. Réessayez après sa lecture.");
  // A Drive link or an older deposit may not have an immutable content hash.
  const hash = !doc.drive_file_id && doc.content_sha256
    ? doc.content_sha256
    : sha256Hex((await readAffaireDocumentPreview(projectId, documentId, true, signal)).bytes);
  if (hash !== change.selection.sha256) throw conflict(changed);

  const { data, error: updateError } = await context.supabase.from("affaire_intake_documents")
    .update({ extracted_metadata: { ...metadata.data, ifcSelection: change.selection } })
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("id", documentId)
    .eq("upload_status", "uploaded").eq("classification_status", doc.classification_status)
    .eq("updated_at", doc.updated_at).is("deleted_at", null).is("deletion_token", null)
    .select("updated_at").maybeSingle();
  if (updateError) throw internalError("Impossible d’enregistrer le choix des réseaux.", updateError);
  if (!data) throw conflict(changed);
  return { updatedAt: data.updated_at, selection: change.selection };
}
