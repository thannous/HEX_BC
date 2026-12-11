import "server-only";
import { conflict } from "@/lib/http/api-response";
import type { createServiceRoleClient } from "@/lib/supabase/service-role";
import { launchError } from "./launch-request-errors-server";

/** Read-only, including on an unrecognised key. Older databases cannot yet preserve prior answers on publication. */
export async function planReadingReceipt(
  service: ReturnType<typeof createServiceRoleClient>,
  scope: {tenantId: string; userId: string},
  projectId: string,
  intentKey: string,
) {
  const { data, error } = await service.rpc("custom_takeoff_plan_command", {
    p_tenant_id: scope.tenantId, p_project_id: projectId, p_actor: scope.userId,
    p_intent_key: intentKey, p_command: null,
  });
  if (error?.code === "PGRST202" || error?.code === "42883") {
    throw conflict("La relecture sera disponible après la mise à jour de la base.");
  }
  if (error) launchError(error, "Impossible de retrouver le reçu de lecture.");
  return data?.[0] ?? null;
}
