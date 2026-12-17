import { assemblyReviewSchema } from "@/lib/estimates/schemas";
import { badRequest, conflict, mapSupabaseError, ok, toErrorResponse } from "@/lib/http/api-response";
import { parseJsonBody } from "@/lib/http/request";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { assertCanWriteEstimateWorkflows } from "@/lib/estimates/write-access";

export async function POST(request: Request) {
  try {
    const { validate, entries } = assemblyReviewSchema.parse(await parseJsonBody(request, badRequest));
    const { supabase, tenantId, tenantRole } = await getAuthenticatedContext();
    assertCanWriteEstimateWorkflows(tenantRole);
    const { data, error } = await supabase.rpc("review_estimate_assemblies", {
      p_tenant_id: tenantId, p_entries: entries, p_validate: validate,
    });
    if (error?.message.includes("ASSEMBLY_REVIEW_STALE")) {
      throw conflict("Un ouvrage a changé. Actualisez la liste et reprenez les contrôles. Aucun changement enregistré.");
    }
    if (error?.message.includes("ASSEMBLY_REVIEW_INCOMPLETE")) {
      throw conflict("Un ouvrage ou un sous-kit est incomplet. Actualisez la liste. Aucun ouvrage validé.");
    }
    if (error) throw mapSupabaseError(error, "Impossible d’enregistrer les contrôles.");
    return ok({ count: data });
  } catch (error) {
    return toErrorResponse(error);
  }
}
