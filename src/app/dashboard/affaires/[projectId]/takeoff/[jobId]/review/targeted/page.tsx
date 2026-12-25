import { notFound } from "next/navigation";

import { TakeoffTargetedReview } from "@/components/takeoff/review/TakeoffTargetedReview";
import { getUserContext } from "@/lib/auth/server";
import { resolveTakeoffReviewScope } from "@/lib/takeoff/version-access-server";
import { isTakeoffEnabled } from "@/lib/takeoff/feature-flags";
import { offersSheetLook } from "@/lib/takeoff/sheet-look/access-server";
import { isAffaireId } from "@/lib/affaires/affaire-route";

export const metadata = { title: "Revue ciblée du métré" };

type Props = {
  params: Promise<{ projectId: string; jobId: string }>;
  searchParams: Promise<{ versionId?: string }>;
};

/**
 * Targeted review of a takeoff job (TI-664 L5c): only the lines the apply guard rejects or finds uncertain, as an atelier
 * screen (docs/design/workspace.md): the plan fills the page, the lines, « Couverture » and the decision float over it
 * as panels, the send in the top strip. Same access as the job's review.
 */
export default async function AffaireTakeoffTargetedReviewPage({ params, searchParams }: Props) {
  const [{ projectId, jobId }, { versionId }] = await Promise.all([params, searchParams]);
  // A malformed id names no affaire: answered before any read, which the database would refuse (22P02).
  if (!isAffaireId(projectId)) notFound();
  const { tenantId, profile } = await getUserContext();

  if (!tenantId) notFound();
  if (!(await isTakeoffEnabled(tenantId))) notFound();

  const [scope, drawingCheck] = await Promise.all([
    resolveTakeoffReviewScope({ projectId, jobId, versionId }),
    // No answer offers no check, and the review never fails for it.
    offersSheetLook(projectId, "check").catch(() => false),
  ]);
  if (!scope) notFound();

  return <TakeoffTargetedReview jobId={jobId} versionId={scope.versionId} canEdit={scope.canEdit} projectId={projectId} drawingCheck={drawingCheck}
    viewerKey={`${tenantId}:${profile?.id ?? ""}`} />;
}
