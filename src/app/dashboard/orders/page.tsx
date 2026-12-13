import { randomUUID } from "node:crypto";

import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { orderDirectoryScope } from "@/lib/purchase-orders/directory-scope";
import { listOrdersPage } from "@/lib/purchase-orders/list";
import { ordersListQuerySchema } from "@/lib/purchase-orders/schemas";
import OrdersPageClient from "./OrdersPageClient";

export default async function OrdersPage() {
  const context = await getAuthenticatedTenantContext().catch(() => null);
  const readId = randomUUID();
  const scope = context ? orderDirectoryScope(context) : undefined;
  // A transient read failure leaves the directory's client retry and error UI available.
  const initialPage = context
    ? await listOrdersPage(ordersListQuerySchema.parse({ view: "page" }), context).catch(() => null)
    : null;
  const naming = await context?.supabase.rpc("document_naming_enabled");
  return <OrdersPageClient namingEnabled={naming?.data ?? true} key={scope ?? readId}
    directoryScope={scope} initialPage={initialPage} readId={readId} />;
}
