import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeftIcon } from "lucide-react";
import { getFreshAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { readRoleHistory, readRolePolicy } from "@/lib/auth/role-policy-server";
import { RoleEditor } from "./role-editor";

export default async function RoleSettingsPage() {
  const { tenantId, tenantName, supabase, tenantRole } = await getFreshAuthenticatedTenantContext();
  if (tenantRole !== "admin") redirect("/dashboard/profile");
  const policy = await readRolePolicy(supabase, tenantId);
  const history = policy.revision ? await readRoleHistory(supabase, tenantId) : [];
  return (
    <main className="mx-auto max-w-6xl space-y-6">
      <header className="space-y-2">
        <Link href="/dashboard/admin" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden="true" size={14} /> Administration
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">Rôles et permissions</h1>
        <p className="text-sm text-muted-foreground">
          Les changements s’appliquent à tous les membres de {tenantName || "cette organisation"}.
          {" "}<Link className="underline underline-offset-4" href="/dashboard/tenants">Gérer les membres</Link>
        </p>
      </header>
      <RoleEditor key={tenantId + "/" + policy.revision} tenantId={tenantId} policy={policy} history={history} />
    </main>
  );
}
