import { notFound } from "next/navigation";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { AffaireAddManualPosteButton } from "@/components/takeoff/AddManualPosteDialog";
import { ProjectPlanCenter } from "@/components/takeoff/ProjectPlanCenter";
import { getUserContext } from "@/lib/auth/server";
import { canWriteAffaireItemList } from "@/lib/affaires/access-server";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { fetchPlanSetsForProject, hasTakeoffAnalysisForProject } from "@/lib/takeoff/plans";
import { notFoundOrRethrow } from "../_lib/not-found";
import { isAffaireId } from "@/lib/affaires/affaire-route";

type Props = {
  params: Promise<{ projectId: string }>;
};

export default async function AffairePlansPage({ params }: Props) {
  const [{ projectId }, { tenantId }] = await Promise.all([
    params,
    getUserContext(),
  ]);
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();

  if (!tenantId) {
    notFound();
  }

  const takeoffEnabled = await isTakeoffEnabled(tenantId);
  if (!takeoffEnabled) {
    notFound();
  }

  const [projectResult, planSetsResult, analysisResult, canAddPoste] = await Promise.all([
    fetchAffaireProjectBasic(projectId).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    ),
    fetchPlanSetsForProject(projectId).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    ),
    hasTakeoffAnalysisForProject(projectId).then(
      (value) => ({ status: "fulfilled" as const, value }),
      (reason: unknown) => ({ status: "rejected" as const, reason }),
    ),
    canWriteAffaireItemList(projectId),
  ]);

  if (projectResult.status === "rejected") notFoundOrRethrow(projectResult.reason);

  const project = projectResult.value;
  const initialPlanSets =
    planSetsResult.status === "fulfilled" ? planSetsResult.value : undefined;

  return (
    <div className="journey-page">
      <AffairePageHead projectId={projectId} projectName={project.name} title="Plans" stage="Étude"
        facts="Rangez les plans PDF de l’affaire en jeux. L’IA s’en sert pour préparer le métré."
        actions={canAddPoste ? <AffaireAddManualPosteButton projectId={projectId} size="sm" /> : undefined} />

      <ProjectPlanCenter
        projectId={projectId}
        initialPlanSets={initialPlanSets}
        hasTakeoffAnalysis={analysisResult.status === "fulfilled" && analysisResult.value}
      />
    </div>
  );
}
