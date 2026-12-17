import { PageHeader } from "@/components/layout/page-header";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { loadTemplates } from "./load";
import { TemplateLibrary } from "./TemplateLibrary";

export default async function OrderTemplatesPage({ searchParams }: { searchParams: Promise<{ identite?: string }> }) {
  const { identite } = await searchParams;
  const ctx = await getAuthenticatedTenantContext();
  const library = await loadTemplates();
  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader className="no-print" breadcrumbs={[{ label: "Bons de commande", href: "/dashboard/orders" }, { label: "Modèles" }]}
        title="Modèles de bons de commande" description={ctx.tenantName ?? library.bank.company.name} />
      <TemplateLibrary key={ctx.tenantId} initial={library} showIdentity={identite === "1"} admin={ctx.isTenantAdmin} />
    </div>
  );
}
