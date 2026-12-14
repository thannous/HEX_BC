"use server";

import { revalidatePath } from "next/cache";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { policySchema } from "@/lib/auth/role-policy-server";

export async function saveRoles(tenantId: string, revision: number, draft: unknown) {
  const { supabase, tenantId: activeId, tenantRole } = await getFreshAuthenticatedTenantContext();
  if (tenantRole !== "admin" || activeId !== tenantId) {
    return { error: "Accès refusé. Vérifiez votre organisation et votre profil." };
  }
  const parsed = policySchema.safeParse(draft);
  if (!parsed.success || !Number.isSafeInteger(revision) || revision < 0) {
    return { error: "Vérifiez les noms des profils et les périmètres autorisés." };
  }
  const { data, error } = await supabase.rpc("save_role_policy", {
    p_tenant_id: activeId, p_revision: revision, p_roles: parsed.data,
  });
  if (error?.code === "40001") {
    return { error: "Un autre administrateur a modifié ces réglages. Rechargez la page avant de les reprendre." };
  }
  if (error || data !== revision + 1) return { error: "Enregistrement non confirmé. Vérifiez vos droits et réessayez." };
  revalidatePath("/dashboard", "layout");
  return { error: null };
}
