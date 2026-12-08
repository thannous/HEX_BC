import { notFound, redirect } from "next/navigation";

import { getUserContext } from "@/lib/auth/server";
import { analysisPerimeterPlan, readTakeoffReviewAccess } from "@/lib/takeoff/analysis-perimeter-server";
import { analysisPerimeterHref } from "@/lib/takeoff/item-detail-address";
import { resolveTakeoffReviewLink } from "@/lib/takeoff/review-link";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { fetchAffaireProjectBasic } from "@/lib/affaires/server";
import TakeoffReviewPage from "@/components/takeoff/TakeoffReviewPage";
import { TakeoffPlanLocationsPanel } from "@/components/takeoff/TakeoffPlanLocationsPanel";
import { TakeoffRequestPlansNav } from "@/components/takeoff/TakeoffRequestPlansNav";
import { isAffaireId } from "@/lib/affaires/affaire-route";

type Props = {
  params: Promise<{ projectId: string; jobId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function AffaireTakeoffReviewPage({ params, searchParams }: Props) {
  const [{ projectId, jobId }, query] = await Promise.all([params, searchParams]);
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();
  // A version given twice names none: not found, as the access check below answers it.
  if (Array.isArray(query.versionId)) notFound();
  const versionId = query.versionId;
  const { tenantId, profile } = await getUserContext();

  if (!tenantId) notFound();

  const enabled = await isTakeoffEnabled(tenantId);
  if (!enabled) notFound();

  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    for (const entry of Array.isArray(value) ? value : value === undefined ? [] : [value]) search.append(name, entry);
  }
  const access = await readTakeoffReviewAccess({ projectId, jobId, versionId, search });
  if (!access) notFound();
  const { scope, link, facts } = access;
  const viewerKey = `${tenantId}:${profile?.id ?? ""}`;
  // The postes a job read against the list on its plan are listed by the poste's detail, on its one address: the
  // analysis perimeter, which opens them with these same checks (analysis-perimeter-server.ts).
  const planKey = analysisPerimeterPlan(access, search);
  if (planKey) redirect(analysisPerimeterHref(link.projectId, { planKey, jobId: link.jobId }, search));

  // What the review would render is decided with the version it opens in (the link's, else the job's own).
  const destination = resolveTakeoffReviewLink(link, facts, { versionId: scope.versionId });
  if (destination.kind !== "historical") redirect(destination.href);

  // The affaire's name only labels the header: the scope above already proved access, so a failed read leaves it out.
  const projectName = await fetchAffaireProjectBasic(projectId).then((project) => project.name, () => null);
  return (
    <div className="min-w-0">
      <TakeoffReviewPage
        jobId={jobId}
        versionId={scope.versionId} canEdit={scope.canEdit}
        projectId={projectId}
        projectName={projectName}
        readsItemList={facts.readsList}
        viewerKey={viewerKey}
        // The other plans of the same launch request: which are missing, and the way to the next one read.
        plansNav={<TakeoffRequestPlansNav projectId={projectId} jobId={jobId} viewerKey={viewerKey} />}
      />
      <TakeoffPlanLocationsPanel jobId={jobId} />
    </div>
  );
}
