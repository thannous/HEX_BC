import { DpgfStepper } from "@/components/DpgfStepper";
import { CatalogueManager } from "@/components/catalogue/CatalogueManager";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageTabs } from "@/components/layout/page-tabs";
import { REFERENTIEL_TABS, REFERENTIEL_TABS_LABEL } from "@/lib/navigation/section-tabs";

type DashboardCataloguePageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function DashboardCataloguePage({ searchParams }: DashboardCataloguePageProps) {
  const { import_id: importId } = await searchParams;
  return (
    <PageLayout className="animate-fade-in" tabs={<PageTabs label={REFERENTIEL_TABS_LABEL} tabs={REFERENTIEL_TABS} section="referentiel" />} header={
      <PageHeader title="Catalogue" />
    }>
      {typeof importId === "string" && importId ? <DpgfStepper importId={importId} /> : null}

      <CatalogueManager />
    </PageLayout>
  );
}
