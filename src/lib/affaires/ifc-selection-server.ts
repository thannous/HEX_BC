import "server-only";

import { requireAffaireAccess } from "./access-server";
import { AFFAIRE_INTAKE_BUCKET, getAffaireIntakeFileExtension } from "./intake";
import { readAffaireDocumentPreview } from "./intake-document-preview";
import { ifcSelectionSchema, type IfcChoice, type IfcSelection } from "@/lib/cad/ifc-selection";
import { badRequest, conflict, forbidden, internalError, notFound } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { sha256Hex } from "@/lib/takeoff/sha256";

type Change = { revision: number; selection: IfcSelection };
const changed = "La maquette ou le choix a changé. Rouvrez la pièce pour vérifier les réseaux.";
const same = (left: IfcSelection | null, right: IfcSelection) =>
  left?.sha256 === right.sha256 && left.catalogue === right.catalogue && left.mask === right.mask;

/** Only an active document the caller can see (or edit) can address its own selection. */
export async function documentIfcChoice(
  projectId: string, documentId: string, change?: Change, signal?: AbortSignal,
): Promise<IfcChoice> {
  const { context, project } = await requireAffaireAccess(projectId, change ? "write" : "read");
  const active = () => context.supabase.from("affaire_intake_documents")
    .select("id,upload_id,created_at,file_name,content_sha256,drive_file_id,storage_path,estimate_projects!affaire_intake_documents_project_id_fkey!inner(is_archived)")
    .eq("estimate_projects.is_archived", false)
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("id", documentId)
    .eq("upload_status", "uploaded").is("deleted_at", null).is("deletion_token", null)
    .maybeSingle();
  const { data: doc, error } = await active();
  if (error) throw internalError("Impossible de lire le choix des réseaux.", error);
  if (!doc || (!doc.storage_path && !doc.drive_file_id)) throw notFound("Cette pièce n’est plus disponible.");
  if (getAffaireIntakeFileExtension(doc.file_name) !== "ifc") throw badRequest("Choisissez une maquette IFC.");

  // As for DCE inventories, a private, server-only folder outside tenant object paths.
  // Never update the document: even updated_at is an input to brief and analysis leases.
  const key = sha256Hex(JSON.stringify([context.tenantId, project.id, doc.upload_id, doc.id, doc.created_at]));
  const folder = `ifc-choices-v1/${key}`;
  const storage = createServiceRoleClient().storage.from(AFFAIRE_INTAKE_BUCKET);
  async function latest(): Promise<IfcChoice> {
    const { data: list, error } = await storage.list(folder, { limit: 1, sortBy: { column: "name", order: "desc" } });
    if (error || !list) throw internalError("Impossible de vérifier le choix des réseaux.", error);
    if (!list.length) return { revision: 0, selection: null };
    const name = list[0].name;
    if (!/^\d{9}$/.test(name)) throw conflict(changed);
    const file = await storage.download(`${folder}/${name}`);
    if (file.error || !file.data || file.data.size > 12 * 1024) throw conflict(changed);
    const selection = ifcSelectionSchema.parse(JSON.parse(await file.data.text()));
    return { revision: Number(name), selection };
  }
  const current = await latest();
  if (!change) return current;

  // A Drive link or an older deposit may not have an immutable content hash.
  const hash = !doc.drive_file_id && doc.content_sha256
    ? doc.content_sha256
    : sha256Hex((await readAffaireDocumentPreview(projectId, documentId, true, signal)).bytes);
  if (hash !== change.selection.sha256) throw conflict(changed);
  if (same(current.selection, change.selection)) return current;
  if (current.revision !== change.revision || current.revision === 999_999_999) throw conflict(changed);

  // The slot is immutable. Two tabs starting at the same revision cannot overwrite each other.
  const revision = current.revision + 1;
  const path = `${folder}/${String(revision).padStart(9, "0")}`;
  // A Drive download can be slow. Recheck live write rights, the active project and the same
  // document through the member's client, independent of the memoized request context.
  const [rights, refreshed] = await Promise.all([
    context.supabase.rpc("can_access_affaire_intake_project", { p_project_id: project.id, p_tenant_id: context.tenantId }),
    active(),
  ]);
  if (rights.error || !rights.data) throw forbidden("Accès refusé à cette affaire.");
  const now = refreshed.data;
  if (refreshed.error || !now || now.id !== doc.id || now.upload_id !== doc.upload_id || now.created_at !== doc.created_at
    || now.content_sha256 !== doc.content_sha256 || now.drive_file_id !== doc.drive_file_id
    || now.storage_path !== doc.storage_path || now.file_name !== doc.file_name) throw conflict(changed);
  const { error: saveError } = await storage.upload(path, Buffer.from(JSON.stringify(change.selection)), {
    contentType: "application/octet-stream", upsert: false, cacheControl: "0",
  });
  if (saveError) {
    const winner = await latest();
    if (same(winner.selection, change.selection)) return winner;
    if (winner.revision !== current.revision) throw conflict(changed);
    throw internalError("Impossible d’enregistrer le choix des réseaux.", saveError);
  }
  return { revision, selection: change.selection };
}
