"use server";

import { sha256Hex } from "@/lib/takeoff/sha256";
import { matchesZoneSheet } from "@/lib/affaires/plan-zone-page-server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { readLinkedDriveDocument } from "@/lib/affaires/google-drive/content";
import { AFFAIRE_INTAKE_BUCKET, isAffaireIntakeReanalysisPending } from "@/lib/affaires/intake";
import { readEditableIntakeDocument } from "@/lib/affaires/intake-editable-document-server";
import { detectDrawingKind } from "@/lib/takeoff/drawing-view";
import { zoneBookSchema, zoneSheetSchema } from "@/lib/takeoff/sheet-zones";

const request = z.strictObject({
  projectId: z.uuid(), documentId: z.uuid(), updatedAt: z.string().datetime({ offset: true }),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), sheet: zoneSheetSchema,
});
const conflict = { error: "Le plan a changé. Actualisez le dossier avant de reprendre les cadres." };

// Saving geometry is independent of confirming a category, launching analysis or editing a sealed preparation.
export async function savePlanZones(input: z.infer<typeof request>) {
  const { projectId, documentId, updatedAt, sheet, sha256 } = request.parse(input);
  const { context, project } = await requireAffaireAccess(projectId, "write");
  const document = await readEditableIntakeDocument(context, project.id, documentId);
  if (document.document_kind !== "plans" || !/\.pdf$/i.test(document.file_name) || document.upload_status !== "uploaded" ||
    isAffaireIntakeReanalysisPending(document) || ["processing", "queued"].includes(document.classification_status) || updatedAt !== document.updated_at) return conflict;
  const file = document.storage_path
    ? await (await context.supabase.storage.from(AFFAIRE_INTAKE_BUCKET).download(document.storage_path)).data?.arrayBuffer()
    : (await readLinkedDriveDocument(document))?.bytes;
  if (!file) return conflict;
  const bytes = new Uint8Array(file);
  const hash = sha256Hex(bytes);
  if (hash !== sha256) return conflict;
  if (!await matchesZoneSheet(bytes, sheet))
    return { error: "Impossible de vérifier le format de la feuille. Rouvrez le PDF." };
  const previous = document.extracted_metadata.drawingView ?? { kind: detectDrawingKind(document.file_name) ?? "autre" };
  const sheets = (previous.scaleSheets?.sha256 === hash ? previous.scaleSheets.sheets : []).filter(entry => entry.page !== sheet.page);
  if (sheet.zones.length) sheets.push(sheet);
  const book = zoneBookSchema.safeParse({ sha256, sheets: sheets.sort((a, b) => a.page - b.page) });
  if (!book.success) return { error: "Limite de 100 feuilles annotées par fichier atteinte." };
  const drawingView = { ...previous, scaleSheets: sheets.length ? book.data : undefined };
  const result = await context.supabase.from("affaire_intake_documents")
    .update({ extracted_metadata: { ...document.extracted_metadata, drawingView } } as never)
    .eq("tenant_id", context.tenantId).eq("project_id", project.id).eq("id", documentId)
    .eq("updated_at", updatedAt).eq("document_kind", "plans").eq("upload_status", "uploaded")
    .is("deleted_at", null).is("deletion_token", null).select("updated_at").maybeSingle();
  if (result.error) return { error: "Enregistrement impossible. Réessayez." };
  if (!result.data) return conflict;
  revalidatePath("/dashboard/affaires/" + project.id);
  return { updatedAt: result.data.updated_at };
}
