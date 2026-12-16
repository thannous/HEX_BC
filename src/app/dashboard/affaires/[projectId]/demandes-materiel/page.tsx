import { ConsultationEntry } from "@/components/estimates/consultation/ConsultationEntry";
import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { SupplierTariffImportLink } from "@/components/affaires/SupplierDocumentsHint";
import { AffaireSupplyCost } from "@/components/material-requests/AffaireSupplyCost";
import { MaterialRequestsList } from "@/components/material-requests/MaterialRequestsList";

import { loadMaterialRequestAffaire } from "./_lib/affaire";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { notFound } from "next/navigation";

type Props = {
  params: Promise<{ projectId: string }>;
};

export default async function AffaireMaterialRequestsPage({ params }: Props) {
  const { projectId } = await params;
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();
  const project = await loadMaterialRequestAffaire(projectId);

  return (
    <>
      <AffairePageHead projectId={projectId} projectName={project.name} title="Achats"
        actions={project.canEditCatalogue ? <SupplierTariffImportLink /> : undefined}
        facts="Ce que les fournitures coûtent à l’affaire, et les demandes de matériel des techniciens, de l’original jusqu’au bon de commande." />

      <div className="space-y-8">
        {project.canCreateSupplyType && <ConsultationEntry key={projectId} projectId={projectId} />}
        {/* The steering figures first: under the list, the owner did not find them. */}
        <AffaireSupplyCost projectId={projectId} />
        <MaterialRequestsList projectId={projectId} />
      </div>
    </>
  );
}
