import { DpgfStepper } from "@/components/DpgfStepper";
import { CatalogueManager } from "@/components/catalogue/CatalogueManager";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageTabs } from "@/components/layout/page-tabs";
import { REFERENTIEL_TABS, REFERENTIEL_TABS_LABEL } from "@/lib/navigation/section-tabs";

export default function DashboardCataloguePage() {
  return (
    <PageLayout className="animate-fade-in" tabs={<PageTabs label={REFERENTIEL_TABS_LABEL} tabs={REFERENTIEL_TABS} section="referentiel" />} header={
      <PageHeader
        title="Catalogue"
        description="Gérez les articles du catalogue et liez les lignes importées aux produits."
      />
    }>
      <DpgfStepper />

      <CatalogueManager />
    </PageLayout>
  );
}
