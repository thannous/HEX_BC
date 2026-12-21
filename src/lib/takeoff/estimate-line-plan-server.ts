import "server-only";

import { z } from "zod";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { selectInChunks } from "@/lib/supabase/in-chunks";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { conflict } from "@/lib/http/api-error";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { readAffaireItemLine } from "@/lib/takeoff/item-table-server";
import { readPlanRevisionSelection } from "@/lib/takeoff/rules/plan-revisions-server";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import type { Database } from "@/types/database";
import type { SupabaseClient } from "@supabase/supabase-js";

const dpgfOrigin = z.object({ import_id: z.uuid(), mapped_row_id: z.uuid() });

export async function estimateLineTakeoffPlan(member: AuthenticatedTenantContext, version: string, lineId: string) {
  const client = member.supabase as unknown as SupabaseClient<Database>;
  const { data: estimate } = await client.from("estimate_versions").select("project_id")
    .eq("tenant_id", member.tenantId).eq("id", version).maybeSingle();
  if (!estimate?.project_id) throw conflict("Le devis n’est plus disponible.");
  const projectId = estimate.project_id;
  if (!await isTakeoffEnabled(member.tenantId)) throw conflict("Le métré est indisponible dans cette affaire.");
  const { data: line, error } = await client.from("estimate_items").select("source_provider,source_metadata")
    .eq("tenant_id", member.tenantId).eq("version_id", version).eq("id", lineId).eq("item_type", "line").maybeSingle();
  if (error) throw conflict("La ligne du devis n’a pas pu être lue.");
  const dpgf = dpgfOrigin.safeParse(line?.source_metadata);
  if (line?.source_provider !== "dpgf" || !dpgf.success) throw conflict("Cette ligne n’a pas de rapprochement DPGF avec un poste de métré.");
  const { data: list, error: listError } = await client.from("takeoff_list_revisions").select("id")
    .eq("tenant_id", member.tenantId).eq("project_id", projectId).order("revision", { ascending: false }).limit(1).maybeSingle();
  if (listError) throw conflict("La liste des postes n’a pas pu être lue.");
  if (!list) throw conflict("Cette affaire ne dispose pas encore d’une liste de postes de métré.");
  const access = await requireAffaireAccess(projectId, "read");
  const { data: lineage, error: lineageError } = await createServiceRoleClient().rpc("read_estimate_dpgf_raw_rows", {
    p_tenant_id: member.tenantId, p_version_id: version,
  }).eq("estimate_item_id", lineId).eq("import_id", dpgf.data.import_id)
    .eq("mapped_row_id", dpgf.data.mapped_row_id).maybeSingle();
  if (lineageError) throw conflict("La filiation DPGF de cette ligne a changé. Rechargez le devis.");
  const { data: items, error: itemError } = await client.from("takeoff_list_revision_entries").select("item_id")
    .eq("tenant_id", member.tenantId).eq("project_id", projectId).eq("revision_id", list.id)
    .eq("origin->>importId", dpgf.data.import_id)
    .eq(lineage?.raw_row_id ? "origin->>rawRowId" : "origin->>mappedRowId", lineage?.raw_row_id ?? dpgf.data.mapped_row_id).limit(2);
  if (itemError) throw conflict("Le rapprochement de la ligne du devis n’a pas pu être lu.");
  if (items?.length !== 1) throw conflict("Choisissez la ligne correspondante dans la liste des postes de l’affaire.");
  const itemId = items[0].item_id;
  const detail = await readAffaireItemLine(projectId, itemId, true);
  if (!detail || detail.listRevisionId !== list.id) throw conflict("La liste des postes a changé. Rechargez le devis.");
  const candidates = detail.line.readings.flatMap((reading) => {
    if (!reading.answer) return [];
    const pages = new Set(reading.answer.observations.flatMap((observation) =>
      observation.page && observation.role === "contribution" && observation.row && !observation.row.isExcluded ? [observation.page] : []));
    return pages.size > 0 ? [{ reading, pages, answerId: reading.answer.answerId }] : [];
  });
  const [choices, sources] = await Promise.all([
    readPlanRevisionSelection(access.context, projectId),
    selectInChunks(candidates.map(({ answerId }) => answerId), (ids) => client.from("takeoff_item_answers")
      .select("id,plan_file_id,plan_content_sha256,plan_generation")
      .eq("tenant_id", member.tenantId).eq("project_id", projectId).eq("item_id", itemId).in("id", ids)),
  ]);
  if (sources.error) throw conflict("Les révisions des plans du poste n’ont pas pu être lues.");
  const byAnswer = new Map(sources.data.map((row) => [row.id, row]));
  const matching = candidates.filter(({ reading, answerId }) => {
    const proof = byAnswer.get(answerId);
    return proof?.plan_file_id && choices({ document_id: proof.plan_file_id, document_name: reading.planName, revision: null,
      logical_document_id: reading.planKey, content_hash: proof.plan_content_sha256, source_version: proof.plan_generation ?? "" }).length === 0;
  });
  if (!matching.length) {
    throw conflict("Aucune feuille retenue ne porte encore une mesure de ce poste. Vérifiez la préparation du métré.");
  }
  // The DPGF row already identified a unique poste. Open its first eligible tab in
  // the detail's own order. This sets the viewport only, never the retained quantity.
  const [{ reading, pages, answerId }] = matching;
  const page = pages.size === 1 ? [...pages][0] : null;
  return { poste: itemId, plan: reading.planName.slice(0, 100), planCount: matching.length, page, href: takeoffItemDetailHref({
    projectId, itemId, versionId: version, planKey: reading.planKey, jobId: reading.answer?.jobId, answerId, page,
  }) };
}
