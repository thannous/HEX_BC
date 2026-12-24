import { DpgfStepper } from "@/components/DpgfStepper";
import { ImportWizard } from "@/components/imports/ImportWizard";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";

export default function DashboardImportsPage() {
  return (
    <PageLayout className="animate-fade-in" header={<PageHeader title="Import DPGF" />}>
      <DpgfStepper />

      <ImportWizard />
    </PageLayout>
  );
}
