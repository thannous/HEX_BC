import Link from "next/link";
import { redirect } from "next/navigation";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants } from "@/components/ui/button";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { readRoleHistory, readRolePolicy } from "@/lib/auth/role-policy-server";
import { RoleEditor } from "./role-editor";

export default async function RoleSettingsPage() {
  const { tenantId, tenantName, supabase, tenantRole } = await getFreshAuthenticatedTenantContext();
  if (tenantRole !== "admin") redirect("/dashboard/profile");
  const policy = await readRolePolicy(supabase, tenantId);
  const history = policy.revision ? await readRoleHistory(supabase, tenantId) : [];
  return (
    <div>
      <PageHeader
        breadcrumbs={[{ label: "Administration", href: "/dashboard/admin" }]}
        title="Rôles et permissions"
        description={`Les changements s’appliquent à tous les membres de ${tenantName || "cette organisation"}.`}
        actions={<Link className={buttonVariants({ variant: "outline" })} href="/dashboard/tenants">Gérer les membres</Link>}
      />
      <RoleEditor key={tenantId + "/" + policy.revision} tenantId={tenantId} policy={policy} history={history} />
    </div>
  );
}
