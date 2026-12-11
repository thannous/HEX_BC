"use server";

import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canWritePurchaseOrders } from "@/lib/purchase-orders/access";
import { bankSchema, choiceSchema, type OrderBank, type OrderChoice } from "@/lib/purchase-orders/templates";

export async function publishTemplates(tenantId: string, revision: number, bank: OrderBank) {
  const ctx = await getFreshAuthenticatedTenantContext();
  if (!ctx.isTenantAdmin || tenantId !== ctx.tenantId) return { error: "Seul un administrateur de cette entreprise peut enregistrer les modèles." };
  const input = bankSchema.safeParse(bank);
  if (!input.success || !Number.isSafeInteger(revision) || revision < 0) {
    return { error: "Vérifiez les coordonnées, le logo, les noms et les messages des modèles." };
  }
  const { data, error } = await ctx.supabase.rpc("save_order_template_bank", {
    p_tenant_id: tenantId, p_revision: revision, p_bank: input.data,
  });
  if (error || data == null) return { error: error?.message === "TEMPLATE_BANK_CHANGED"
    ? "Les modèles ont changé. Rechargez la page avant de réessayer."
    : "Enregistrement des modèles impossible." };
  return { revision: data };
}

export async function chooseTemplate(orderId: string, revision: number, choice: OrderChoice) {
  const ctx = await getFreshAuthenticatedTenantContext();
  const parsed = choiceSchema.safeParse(choice);
  if (!parsed.success || ctx.tenantId !== parsed.data.tenantId || !Number.isSafeInteger(revision) ||
    !await canWritePurchaseOrders(ctx.supabase, ctx.userId, ctx.tenantId)) return false;
  const { data, error } = await ctx.supabase.from("purchase_orders")
    .update({ document_template: { ...parsed.data, expectedRevision: revision } })
    .eq("tenant_id", ctx.tenantId).eq("id", orderId).eq("edit_revision", revision)
    .eq("status", "draft").eq("template_locked", false).select("id").single();
  return !error && data?.id === orderId;
}
