import { redirect } from "next/navigation";

import { getUserContext } from "@/lib/auth/server";

export async function renderAdminTakeoffMetricsPage() {
  const { profile, tenantId } = await getUserContext();

  if (!profile || !tenantId || profile.tenant_role !== "admin") {
    redirect("/dashboard/profile");
  }

  const { TakeoffMetricsDashboard } = await import("@/components/takeoff/TakeoffMetricsDashboard");

  return <TakeoffMetricsDashboard tenantId={tenantId} />;
}
