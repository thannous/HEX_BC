import { notFound } from "next/navigation";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { ProjectPlanCenter } from "@/components/takeoff/ProjectPlanCenter";
import { getUserContext } from "@/lib/auth/server";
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

  const [projectResult, planSetsResult, analysisResult] = await Promise.allSettled([
    fetchAffaireProjectBasic(projectId),
    fetchPlanSetsForProject(projectId),
    hasTakeoffAnalysisForProject(projectId),
  ]);

  if (projectResult.status === "rejected") notFoundOrRethrow(projectResult.reason);

  const project = projectResult.value;
  const initialPlanSets =
    planSetsResult.status === "fulfilled" ? planSetsResult.value : undefined;

  return (
    <div className="journey-page">
      <AffairePageHead projectId={projectId} projectName={project.name} title="Plans" stage="Étude"
        facts="Rangez les plans PDF de l’affaire en jeux. L’IA s’en sert pour préparer le métré." />

      <ProjectPlanCenter
        projectId={projectId}
        initialPlanSets={initialPlanSets}
        hasTakeoffAnalysis={analysisResult.status === "fulfilled" && analysisResult.value}
      />
    </div>
  );
}
