import { redirect } from "next/navigation";

import { CompanyClientMailTemplateSettings } from "@/components/estimates/client-mail/ClientMailTemplateSettings";
import { PageHeader } from "@/components/layout/page-header";
import { getUserContext } from "@/lib/auth/server";

/**
 * TI-859: the company's templates of the client mail of a quote, used where a member wrote none of their own. Admins
 * of the active tenant only: decided here on the server, then again by the action and the database functions.
 */
export default async function AdminClientMailPage() {
  const { profile, tenantId } = await getUserContext();

  if (!profile || !tenantId || profile.tenant_role !== "admin") {
    redirect("/dashboard/profile");
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Administration", href: "/dashboard/admin" },
          { label: "Mail client" },
        ]}
        title="Mail client"
        description="Les textes proposés à chaque membre pour accompagner un préchiffrage ou un devis. Chacun peut les adapter dans son profil."
      />
      <div data-slot="card" className="flex max-w-6xl flex-col gap-6 rounded-card border border-border bg-surface p-card shadow-card">
        <CompanyClientMailTemplateSettings />
      </div>
    </div>
  );
}
