import { IndicesManager } from "@/components/catalogue/IndicesManager";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageTabs } from "@/components/layout/page-tabs";
import { TARIFS_TABS, TARIFS_TABS_LABEL } from "@/lib/navigation/section-tabs";

export default function DashboardIndicesPage() {
  return (
    <PageLayout className="animate-fade-in" tabs={<PageTabs label={TARIFS_TABS_LABEL} tabs={TARIFS_TABS} section="tarifs" />} header={
      <PageHeader
        title="Indices matière"
        description="Créez, modifiez et mettez à jour en masse les indices de révision des prix matière."
      />
    }>

      <IndicesManager />
    </PageLayout>
  );
}
