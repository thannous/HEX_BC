import "server-only";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { readAffaireItemTable } from "@/lib/takeoff/item-table-server";
import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";
import { asRecord } from "@/lib/value-guards";
import { reviewPlanSelection } from "../review/plans-server";
import type { AuthenticatedContext } from "../server-context";
import { retainedMeasure, type Measure } from "./measurements";

export async function readMeasurements(context: AuthenticatedContext, projectId: string, versionId: string) {
  const { supabase, tenantId } = context;
  const measures: Measure[] = [];
  if (!await isTakeoffEnabled(tenantId, { supabase })) return { measures, note: "Métré indisponible. Quantités du devis uniquement." };
  let listRevision = "";
  let total = 0;
  const rows: ItemTableResponseLine[] = [];
  do {
    const { list, page } = await readAffaireItemTable(projectId, {
      scope: { kind: "affaire" }, filter: {}, offset: rows.length, limit: 250, focusItemId: null,
    }, false, false, { includeVerticalPart: true });
    if (page.offset !== rows.length || (rows.length && (total !== page.total || listRevision !== list?.revisionId)) ||
        (!page.lines.length && rows.length < page.total)) throw new Error("Liste de métré modifiée.");
    listRevision = list?.revisionId ?? "";
    total = page.total;
    rows.push(...page.lines);
  } while (rows.length < total);
  if (!rows.length) return { measures, note: "Aucun poste de métré. Quantités du devis uniquement." };
  if (new Set(rows.map(r => r.itemId)).size !== total) throw new Error("Métré incomplet.");
  const access = await requireAffaireAccess(projectId, "read");
  if (access.context.tenantId !== tenantId || access.context.userId !== context.userId) throw new Error("Session modifiée.");
  const retained = rows.filter(row => row.retained && row.decision !== "set_aside");
  const ids = [...new Set(retained.flatMap(row => row.readings.flatMap(r => r.answer ? [r.answer.answerId] : [])))];
  const scope = { tenant_id: tenantId, project_id: projectId };
  const [selection, proofs, origins, register] = await Promise.all([
    ids.length ? reviewPlanSelection(access, projectId) : undefined,
    selectInChunks(ids, chunk => supabase.from("takeoff_item_answers").select("id,plan_file_id,plan_content_sha256")
      .match(scope).eq("comparison_only", false).in("id", chunk)),
    selectInChunks(retained.filter(r => r.origin === "dpgf").map(r => r.itemId), chunk =>
      supabase.from("takeoff_list_revision_entries").select("item_id,origin").match(scope).eq("revision_id", listRevision).in("item_id", chunk)),
    retained.some(r => r.verticalPart?.status === "counted") ? loadTakeoffVerticalRegister({ projectId }) : undefined,
  ]);
  if (proofs.error || origins.error) throw new Error("Provenance indisponible.");
  const dpgf = new Map(origins.data.map(o => [o.item_id, asRecord(o.origin)]));
  const selected = new Map(selection?.selected.map(s => [s.document_id, s]));
  const plans = new Map(proofs.data.flatMap(proof => {
    const source = selected.get(proof.plan_file_id);
    return source && source.content_hash === proof.plan_content_sha256 ? [[proof.id, { name: source.document_name, index: source.revision,
      pages: source.pages, pageCount: source.sealed_page_count ?? source.page_count,
      generation: JSON.stringify([source.document_id, source.revision, source.source_version, source.content_hash, source.pages]),
      current: selection?.index.get(proof.plan_file_id)?.content_hash === proof.plan_content_sha256 }] as const] : [];
  }));
  for (const row of retained) {
    const measure = retainedMeasure(row, { projectId, versionId, listRevision, plans, register });
    if (!measure) continue;
    const origin = dpgf.get(row.itemId);
    if (origin?.importId && origin.mappedRowId) measure.dpgf = JSON.stringify([origin.importId, origin.mappedRowId]);
    measures.push(measure);
  }
  return { measures, note: measures.length ? "" : "Aucune quantité retenue. Quantités du devis uniquement." };
}
