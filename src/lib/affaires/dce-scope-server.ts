import "server-only";
import { createHash } from "node:crypto";
import { conflict } from "@/lib/http/api-error";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { AffaireAccessProject } from "./access-server";
import { AFFAIRE_INTAKE_BUCKET, type AffaireIntakeExtractedMetadata } from "./intake";

type Scope = NonNullable<AffaireIntakeExtractedMetadata["dceScopes"]>[number];

export function dceRoot(tenant: string, project: string, owner: string, created: string) {
  const identity = createHash("sha256")
    .update(owner + "/" + created)
    .digest("hex");
  return "dce-v1/" + tenant + "/" + project + "/" + identity + "/";
}

// The brief worker has already checked the project and its lease. It must not publish
// or send partially projected scope changes to a model if a concurrent edit interrupted finish.
export async function confirmedScopes(project: AffaireAccessProject, scopes: Scope[]) {
  if (!scopes.length) return [];
  const service = createServiceRoleClient();
  const { data } = await service
    .from("estimate_projects")
    .select("created_at")
    .eq("tenant_id", project.tenant_id)
    .eq("id", project.id)
    .eq("user_id", project.user_id)
    .eq("is_archived", false)
    .maybeSingle();
  if (!data) throw conflict("Impossible de vérifier le périmètre de l’affaire.");
  const root = dceRoot(project.tenant_id, project.id, project.user_id, data.created_at);
  const latest = new Map<string, Scope>();
  for (const scope of scopes) {
    const old = latest.get(scope.id);
    if (!old || old.date < scope.date || (old.date === scope.date && old.receipt < scope.receipt))
      latest.set(scope.id, scope);
  }
  for (const scope of latest.values()) {
    const receipt = await service.storage
      .from(AFFAIRE_INTAKE_BUCKET)
      .download(root + scope.id + "/applied/" + scope.receipt);
    if (!receipt.data || (await receipt.data.text()) !== JSON.stringify(scope))
      throw conflict("La validation des lots est incomplète. Reprenez le dépôt avant de préparer le brief.");
  }
  return [...latest.values()].flatMap((scope) => scope.lots);
}
