import { notFound } from "next/navigation";
import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { PlanDeReperage } from "@/components/takeoff/reperage/PlanDeReperage";
import { isAffaireId } from "@/lib/affaires/affaire-route";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import { getUserContext } from "@/lib/auth/server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { readReperage } from "@/lib/takeoff/reperage/server";
import { notFoundOrRethrow } from "../../../_lib/not-found";
export default async function ReperePage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ vertical?: string }>;
}) {
  const [{ projectId }, { tenantId }, { vertical }] = await Promise.all([params, getUserContext(), searchParams]);
  if (!isAffaireId(projectId) || !tenantId || !(await isTakeoffEnabled(tenantId))) notFound();
  const [project, data] = await Promise.all([fetchAffaireProjectBasic(projectId), readReperage(projectId)]).catch(
    notFoundOrRethrow,
  );
  return (
    <div className="journey-page">
      <AffairePageHead
        projectId={projectId}
        projectName={project.name}
        title="Plan de repérage"
        stage="Étude"
        parents={[
          { label: "Liaisons verticales", href: `/dashboard/affaires/${projectId}/takeoff/liaisons-verticales` },
        ]}
      />
      {data ? (
        <PlanDeReperage projectName={project.name} project={projectId} initial={data} vertical={vertical} />
      ) : (
        <p>Le plan de repérage est temporairement indisponible.</p>
      )}
    </div>
  );
}
