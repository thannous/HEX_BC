import { ConsultationPage } from "@/components/estimates/consultation/ConsultationPage";
import { AffairePagesSections } from "@/components/affaires/affaire-page-navigation";
import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { SupplierTariffImportLink } from "@/components/affaires/SupplierDocumentsHint";
import { AffaireSupplyCost } from "@/components/material-requests/AffaireSupplyCost";
import { MaterialRequestsList } from "@/components/material-requests/MaterialRequestsList";

import { loadMaterialRequestAffaire } from "./_lib/affaire";
import { UiText } from "@/components/i18n/ui-copy";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { affairePurchasingLabel } from "@/lib/affaires/sections";
import { notFound } from "next/navigation";

type Props = {
  params: Promise<{ projectId: string }>;
  searchParams?: Promise<{ consultations?: string }>;
};

export default async function AffaireMaterialRequestsPage({ params, searchParams }: Props) {
  const { projectId } = await params;
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();
  const project = await loadMaterialRequestAffaire(projectId);
  // The affair rail and takeoff link open the quote workflow. Existing order links still open purchasing.
  const requested = (await searchParams)?.consultations === "1";
  const study = requested && project.consultations?.estimating;

  return (
    <>
      <AffairePageHead projectId={projectId} projectName={project.name} title={<UiText value={affairePurchasingLabel(project.consultations?.estimating)} />}
        sections={<AffairePagesSections estimating={project.consultations?.estimating} />}
        actions={!study && project.canEditCatalogue ? <SupplierTariffImportLink /> : undefined}
        facts={study ? "Aucun envoi automatique." : undefined} />

      <div className="space-y-4">
        {project.consultations && (requested || !project.consultations.estimating) && <ConsultationPage projectId={projectId} requested={requested} key={[projectId, project.consultations.tenantId, project.consultations.userId].join("/")} {...project.consultations} />}
        {requested && !project.consultations?.versions.length && <p role="status">Aucune consultation : il faut un devis en brouillon ou accepté.</p>}
        {!study && <>
          <AffaireSupplyCost projectId={projectId} />
          <MaterialRequestsList projectId={projectId} />
        </>}
      </div>
    </>
  );
}
