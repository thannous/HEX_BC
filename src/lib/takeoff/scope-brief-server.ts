import "server-only";

import { readScopeInstruction } from "@/lib/affaires/scope-instruction";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";

export async function readScopeBrief(context: Pick<AuthenticatedTenantContext, "supabase" | "tenantId">, projectId: string) {
  const { data, error } = await context.supabase.from("affaire_briefs").select("scope,lots,generation_metadata,updated_at")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de charger le périmètre du dossier.");
  return { updatedAt: data?.updated_at ?? null, scope: data?.scope, lots: data?.lots, instruction: readScopeInstruction(data?.generation_metadata) };
}
