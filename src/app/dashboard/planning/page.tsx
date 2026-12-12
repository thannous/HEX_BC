import { notFound } from "next/navigation";

import { getUserContext } from "@/lib/auth/server";

import { PlanningPreview } from "./PlanningPreview";
import { previewWeek } from "./preview-week";

export default async function PlanningPage() {
  const { profile, tenantId } = await getUserContext();
  if (!tenantId || profile?.tenant_role !== "admin") notFound();

  return <PlanningPreview key={tenantId} initialWeek={previewWeek()} />;
}
