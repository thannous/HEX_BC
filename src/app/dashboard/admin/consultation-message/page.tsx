import { redirect } from "next/navigation";

import { PageHeader } from "@/components/layout/page-header";
import { CompanyConsultationTemplateSettings } from "@/components/material-requests/ConsultationTemplateSettings";
import { getUserContext } from "@/lib/auth/server";

/**
 * TI-691: the company's general template of the supplier consultation message, used by the members who have none
 * of their own. Admins of the active tenant only: decided here on the server, then again by the API and the
 * database functions that write it.
 */
export default async function AdminConsultationMessagePage() {
  const { profile, tenantId } = await getUserContext();

  if (!profile || !tenantId || profile.tenant_role !== "admin") {
    redirect("/dashboard/profile");
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        breadcrumbs={[
          { label: "Administration", href: "/dashboard/admin" },
          { label: "Message de consultation" },
        ]}
        title="Message de consultation"
        description="Utilisé par les membres sans modèle personnel."
      />
      <div data-slot="card" className="flex max-w-6xl flex-col gap-4 rounded-card border border-border bg-surface p-card">
        <CompanyConsultationTemplateSettings />
      </div>
    </div>
  );
}
