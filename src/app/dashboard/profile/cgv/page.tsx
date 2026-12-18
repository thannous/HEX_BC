import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { TermsEditor } from "./TermsEditor";
import { readTermsSettings } from "./settings";

export default async function CompanyTermsPage() {
  const context = await getAuthenticatedContext();
  const settings = await readTermsSettings(context);
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        breadcrumbs={[{ label: "Mon profil", href: "/dashboard/profile" }, { label: "Entreprise" }]}
        title="Conditions générales de vente"
        description={context.tenantName ?? "Entreprise actuelle"}
      />
      {!settings ? <Alert variant="danger">Impossible de charger les CGV. Rechargez la page.</Alert>
        : <TermsEditor key={context.tenantId} tenantId={context.tenantId}
            admin={context.isTenantAdmin} settings={settings} />}
    </div>
  );
}
