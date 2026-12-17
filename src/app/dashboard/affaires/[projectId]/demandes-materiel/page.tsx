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
  const study = project.consultations?.estimating;
  const requested = (await searchParams)?.consultations === "1";

  return (
    <>
      <AffairePageHead projectId={projectId} projectName={project.name} title={study ? "Consultations fournisseurs" : "Achats"}
        sections={<AffairePagesSections estimating={study} />}
        actions={project.canEditCatalogue ? <SupplierTariffImportLink /> : undefined}
        facts={study ? "Préparez vos demandes de prix et comparez les devis reçus avant de reprendre les coûts dans le chiffrage."
          : "Ce que les fournitures coûtent à l’affaire, et les demandes de matériel des techniciens, de l’original jusqu’au bon de commande."} />

      <div className="space-y-8">
        {project.consultations && <ConsultationPage requested={requested} key={[projectId, project.consultations.tenantId, project.consultations.userId].join("/")} {...project.consultations} />}
        {requested && !project.consultations?.versions.length && <p role="status">Aucune consultation accessible sur un devis V3 en brouillon ou accepté.</p>}
        {study && <h2 className="text-lg font-semibold">Achats et demandes de matériel</h2>}
        {/* The steering figures first: under the list, the owner did not find them. */}
        <AffaireSupplyCost projectId={projectId} />
        <MaterialRequestsList projectId={projectId} />
      </div>
    </>
  );
}
