import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { Alert } from "@/components/ui/alert";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";

import { SupplierBasePreviewForm } from "./supplier-base-preview-form";

export default async function ImportSupplierBasePage() {
  const { tenantRole } = await getAuthenticatedTenantContext();
  return (
    <PageLayout
      header={(
      <PageHeader
        breadcrumbs={[
          { label: "Produits", href: "/dashboard/products" },
          { label: "Comparer une base fournisseurs" },
        ]}
        title="Comparer une base fournisseurs"
        description="Aperçu seulement : rien n’est enregistré dans le catalogue."
      />
      )}
    >
      {canAddToCatalogue(tenantRole)
        ? <SupplierBasePreviewForm />
        : <Alert variant="warning">Seuls les administrateurs et les ingénieurs peuvent préparer cet import.</Alert>}
    </PageLayout>
  );
}
