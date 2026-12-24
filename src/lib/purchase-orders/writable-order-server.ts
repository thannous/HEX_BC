import "server-only";

import { NextResponse } from "next/server";

import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canWritePurchaseOrders, getAccessiblePurchaseOrderOrNull } from "@/lib/purchase-orders/access";
import type { OrderStatus } from "@/lib/purchase-orders/lifecycle";

type WritableOrder = { id: string; tenant_id: string; status: OrderStatus; delivery_site_id: string | null };

/** The order when the member may write it in the active company, else the refusal. Its status is each route's to check. */
export async function readWritablePurchaseOrder(
  { supabase, userId, tenantId }: Pick<AuthenticatedTenantContext, "supabase" | "userId" | "tenantId">,
  id: string
): Promise<{ order: WritableOrder; response?: never } | { order?: never; response: NextResponse }> {
  const order = await getAccessiblePurchaseOrderOrNull<WritableOrder>(supabase, id, "id, tenant_id, status, delivery_site_id");
  if (!order || order.tenant_id !== tenantId) {
    return { response: NextResponse.json({ error: "Bon de commande introuvable." }, { status: 404 }) };
  }
  if (!(await canWritePurchaseOrders(supabase, userId, order.tenant_id))) {
    return {
      response: NextResponse.json(
        { error: "Cette action est réservée aux administrateurs et aux chiffreurs." },
        { status: 403 }
      ),
    };
  }
  return { order };
}
