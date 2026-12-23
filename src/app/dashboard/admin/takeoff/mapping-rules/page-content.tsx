import { redirect } from "next/navigation";

import { getUserContext } from "@/lib/auth/server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";

export async function renderAdminTakeoffMappingRulesPage() {
  const { profile, tenantId } = await getUserContext();

  if (!profile || !tenantId || profile.tenant_role !== "admin") {
    redirect("/dashboard/profile");
  }

  const enabled = await isTakeoffEnabled(tenantId);
  if (!enabled) {
    redirect("/dashboard");
  }

  const { MappingRulesManager } = await import("@/components/takeoff/MappingRulesManager");

  return <MappingRulesManager />;
}
