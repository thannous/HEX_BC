import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { readAllRows } from "@/lib/supabase/read-all";
import { storedNaming, type Entity } from "./model";
import { Nomenclature } from "./Nomenclature";

export default async function NomenclaturePage() {
  const { tenantId, tenantName, supabase, isTenantAdmin } = await getAuthenticatedContext();
  if (!isTenantAdmin) redirect("/dashboard/profile");
  const [config, projects, customers, suppliers] = await Promise.all([
    supabase.rpc("read_document_naming", { p_tenant_id: tenantId }),
    readAllRows(() => supabase.from("estimate_projects").select("id,name,reference,estimate_reference", { count: "exact" }).eq("tenant_id", tenantId)),
    readAllRows(() => supabase.from("customers").select("id,name", { count: "exact" }).eq("tenant_id", tenantId)),
    readAllRows(() => supabase.from("suppliers").select("id,name", { count: "exact" }).eq("tenant_id", tenantId)),
  ]);
  const settings = storedNaming.safeParse(config.data);
  if (!settings.success || projects.error || customers.error || suppliers.error) {
    return <>
      <PageHeader title="Nomenclature" breadcrumbs={[{ label: "Administration", href: "/dashboard/admin" }, { label: "Nomenclature" }]} />
      <Alert variant="danger">Impossible de charger la nomenclature de cette entreprise. Rechargez la page.</Alert>
    </>;
  }
  const entities: Entity[] = [
    ...(projects.data ?? []).map(row => ({ ...row, kind: "project" as const })),
    ...(customers.data ?? []).map(row => ({ ...row, kind: "customer" as const })),
    ...(suppliers.data ?? []).map(row => ({ ...row, kind: "supplier" as const })),
  ];
  entities.sort((a,b) => a.name.localeCompare(b.name, "fr"));
  return <Nomenclature key={tenantId} tenantId={tenantId} company={tenantName ?? ""} naming={settings.data} entities={entities} />;
}
