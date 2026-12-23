import "server-only";

import { createServiceRoleClient } from "@/lib/supabase/service-role";

/** Whether the doors to « Compter les objets » are shown. A failed answer shows none: the pages that hold them never fail for it. */
export async function objectReadingOffered(tenantId: string): Promise<boolean> {
  const { data, error } = await createServiceRoleClient().rpc("takeoff_object_reading_is_active", { p_tenant: tenantId });
  return !error && data === true;
}
