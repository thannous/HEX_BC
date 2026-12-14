import { FinanceDashboard } from "@/components/finance/FinanceDashboard";
import { financeData } from "@/lib/finance/server";

export default async function FinancePage() {
  const data = await financeData();
  return <FinanceDashboard key={data.tenantId} data={data} />;
}
