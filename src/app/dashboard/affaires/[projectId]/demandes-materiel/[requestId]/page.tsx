import { notFound } from "next/navigation";

import { MaterialRequestEditor } from "@/components/material-requests/MaterialRequestEditor";

import { loadMaterialRequestAffaire } from "../_lib/affaire";
import { UUID_PATTERN as UUID } from "@/lib/value-guards";
import { isAffaireId } from "@/lib/affaires/affaire-route";

type Props = {
  params: Promise<{ projectId: string; requestId: string }>;
};

export default async function AffaireMaterialRequestPage({ params }: Props) {
  const { projectId, requestId } = await params;
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();
  if (!UUID.test(requestId)) notFound();
  const project = await loadMaterialRequestAffaire(projectId);
  const listHref = `/dashboard/affaires/${projectId}/demandes-materiel`;

  return (
    <div className="material-request-page">
      <MaterialRequestEditor
        projectId={projectId}
        requestId={requestId}
        affaireName={project.name}
        canEditCatalogue={project.canEditCatalogue}
        canCreateSupplyType={project.canCreateSupplyType}
        pageHeader={{ projectId, projectName: project.name, listHref, estimating: project.consultations?.estimating }}
      />
    </div>
  );
}
