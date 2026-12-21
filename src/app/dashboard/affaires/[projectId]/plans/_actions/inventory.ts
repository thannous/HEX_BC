"use server";

import { createHash } from "node:crypto";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { PLAN_FILES_BUCKET } from "@/lib/storage/buckets";
import { buildPlanFileStoragePath, sanitizePlanPdfFilename } from "@/lib/takeoff/plan-file-display-name";
import { readPreparationIntakeDocuments, readPreparationPlanFiles, readPreparationRecord } from "@/lib/takeoff/preparation-repository";
import { toPreparationPlanSource } from "@/lib/takeoff/preparation-sources";
import { takeoffPreparationSchema } from "@/lib/takeoff/preparation";
import { planIndexLabel } from "@/lib/takeoff/plan-index-label";
import { describePlanPages, groupPlanCopies, type PlanEntry } from "@/lib/takeoff/plan-inventory";

export async function planInventoryAction(projectId: string) {
  if (!isAffaireId(projectId)) return null;
  const { context, project } = await requireAffaireAccess(projectId, "read");
  if (!await isTakeoffEnabled(context.tenantId)) return null;
  const [files, pieces, record] = await Promise.all([readPreparationPlanFiles(context, project.id),
    readPreparationIntakeDocuments(context, project.id), readPreparationRecord(context, project.id)]);
  const drawings = new Map(pieces.filter(d => d.document_kind === "plans").map(d => [d.id, d.drawing_view]));
  const draft = takeoffPreparationSchema.safeParse(record?.draft);
  const saved = new Map(draft.success ? draft.data.sources.map(s => [s.document_id, s]) : []);
  const sizes = new Map<number, number>();
  for (const file of files) sizes.set(file.file_size_bytes, (sizes.get(file.file_size_bytes) ?? 0) + 1);
  // Check possible copies and decisions bound to an exact PDF. Bound reads on large affairs and leave unverified copies separate.
  let remaining = 96 * 1024 * 1024, reads = 24, unverified = 0;
  const entries: (PlanEntry & { verified: string | null })[] = [];
  for (const file of files) {
    const intake = file.metadata?.intake_document_id;
    const source = toPreparationPlanSource({ ...file, drawingView: typeof intake === "string" ? drawings.get(intake) : undefined });
    const retained = saved.get(file.id);
    let verified: string | null = null;
    const size = file.file_size_bytes;
    const current = retained?.source_version === source.source_version ? retained : undefined;
    const needsCheck = !!(source.drawing_view?.scaleSheets || current?.page_triage?.accepted || current?.sheet_scales || current?.view_scales);
    if ((sizes.get(size) ?? 0) > 1 || needsCheck) {
      const key = buildPlanFileStoragePath({ tenantId: context.tenantId, setId: file.plan_set_id, fileId: file.id,
        fileName: sanitizePlanPdfFilename(file.file_name) });
      if (key === file.file_path && size > 0 && size <= remaining && reads > 0) {
        remaining -= size;
        reads--;
        const { data } = await context.supabase.storage.from(PLAN_FILES_BUCKET).download(key);
        if (data?.size === size) verified = createHash("sha256").update(new Uint8Array(await data.arrayBuffer())).digest("hex");
      }
      if (!verified) unverified++;
    }
    const stale = needsCheck && (!verified || (current?.content_hash && verified !== current.content_hash)
      || (current?.view_scales && current.view_scales.sha256 !== verified)
      || (current?.sheet_scales && current.sheet_scales.sha256 !== verified)
      || (source.drawing_view?.scaleSheets && source.drawing_view.scaleSheets.sha256 !== verified));
    if (current && !stale) {
      source.revision = current.revision ?? source.revision;
      source.page_triage = current.page_triage;
      source.pages = current.pages;
      source.sealed_page_count = current.sealed_page_count;
      source.sheet_scales = current.sheet_scales;
      source.view_scales = current.view_scales;
    }
    source.content_hash = verified;
    entries.push({ id: file.id, setId: file.plan_set_id, name: source.document_name, verified,
      revision: source.revision ?? planIndexLabel(source.document_name)?.index ?? null, ...(stale
        ? { roles: ["PDF à vérifier avant de reprendre les pages et échelles"], uncertain: true, manual: false }
        : describePlanPages(source)) });
  }
  return { groups: groupPlanCopies(entries), unverified };
}
