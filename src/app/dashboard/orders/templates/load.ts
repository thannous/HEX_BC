import "server-only";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { readBank } from "@/lib/purchase-orders/templates";

export async function loadTemplates() {
  const ctx = await getAuthenticatedTenantContext();
  const { data, error } = await ctx.supabase.rpc("read_order_template_bank", { p_tenant_id: ctx.tenantId });
  if (error) throw new Error("Lecture des modèles impossible.");
  return readBank(data);
}
