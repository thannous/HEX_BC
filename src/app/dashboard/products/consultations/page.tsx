import { notFound } from "next/navigation";
import { z } from "zod";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { CatalogueConsultation } from "@/components/estimates/consultation/CatalogueConsultation";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";

type Params = { articles?: string; ouvrage?: string; source?: string };
export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const { tenantId, userId, tenantRole, tenantName } = await getAuthenticatedTenantContext();
  if (!canAddToCatalogue(tenantRole)) notFound();
  const params = await searchParams;
  const kits = !!params.ouvrage || params.source === "ouvrages";
  const value = kits ? params.ouvrage : params.articles;
  const ids = z
    .array(z.uuid())
    .max(500)
    .safeParse(value ? String(value).split(",") : []);
  if (!ids.success) notFound();
  const scope = tenantId + "/" + userId;
  return (
    <PageLayout
      header={
        <PageHeader title="Consultation fournisseurs" context={["Catalogue", tenantName].filter(Boolean).join(" · ")} />
      }
    >
      <CatalogueConsultation
        key={scope + ":" + kits + ":" + value}
        scope={scope}
        kits={kits}
        ids={[...new Set(ids.data)]}
      />
    </PageLayout>
  );
}
