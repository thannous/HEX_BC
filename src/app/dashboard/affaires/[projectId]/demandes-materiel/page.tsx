import { ConsultationPage } from "@/components/estimates/consultation/ConsultationPage";
import { AffairePagesSections } from "@/components/affaires/affaire-page-navigation";
import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { SupplierTariffImportLink } from "@/components/affaires/SupplierDocumentsHint";
import { AffaireSupplyCost } from "@/components/material-requests/AffaireSupplyCost";
import { MaterialRequestsList } from "@/components/material-requests/MaterialRequestsList";

import { loadMaterialRequestAffaire } from "./_lib/affaire";
import { isAffaireId } from "@/lib/affaires/affaire-route";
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
      <AffairePageHead projectId={projectId} projectName={project.name} title={study ? "Consultations fournisseurs" : "Achats"}
        sections={<AffairePagesSections estimating={project.consultations?.estimating} />}
        actions={!study && project.canEditCatalogue ? <SupplierTariffImportLink /> : undefined}
        facts={study ? "Préparez un brouillon par fournisseur, puis comparez les offres. Aucun envoi automatique."
          : "Ce que les fournitures coûtent à l’affaire, et les demandes de matériel des techniciens, de l’original jusqu’au bon de commande."} />

      <div className="space-y-8">
        {project.consultations && (requested || !project.consultations.estimating) && <ConsultationPage projectId={projectId} requested={requested} key={[projectId, project.consultations.tenantId, project.consultations.userId].join("/")} {...project.consultations} />}
        {requested && !project.consultations?.versions.length && <p role="status">Aucune consultation accessible sur un devis V3 en brouillon ou accepté.</p>}
        {!study && <>
          <AffaireSupplyCost projectId={projectId} />
          <MaterialRequestsList projectId={projectId} />
        </>}
      </div>
    </>
  );
}
