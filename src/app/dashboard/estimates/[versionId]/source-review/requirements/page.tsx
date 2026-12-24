import { notFound, redirect } from "next/navigation";

import { SourceCoverageWorkspace } from "@/components/estimates/source-coverage/SourceCoverageWorkspace";
import { readReviewTrail } from "@/components/estimates/source-reference/source-reference-server";
import reading from "@/components/estimates/estimate-reading.module.css";
import { PageHeader } from "@/components/layout/page-header";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { ApiError } from "@/lib/http/api-response";
import { coverageQuerySchema } from "@/lib/estimates/source-coverage-contracts";
import { readSourceCoverageProposal } from "@/lib/estimates/source-coverage-proposal";
import { readSourceCoverage } from "@/lib/estimates/source-coverage-server";

export default async function SourceCoveragePage({ params, searchParams }: Readonly<{
  params: Promise<{ versionId: string }>;
  /** `treatment`, `targetKind` and `targetId` preselect the review of the requirement it opens (TI-743). */
  searchParams: Promise<{ requirementId?: string | string[]; treatment?: string | string[]; targetKind?: string | string[]; targetId?: string | string[] }>;
}>) {
  const { versionId } = await params;
  const { requirementId, ...preselection } = await searchParams;
  const query = coverageQuerySchema.safeParse({ ...(requirementId === undefined ? {} : { requirementId }), limit: 20 });
  if (!query.success) notFound();
  let context;
  let workspace;
  let proposal;
  let trail;
  try {
    context = await getAuthenticatedTenantContext();
    workspace = await readSourceCoverage(versionId, query.data);
    [proposal, trail] = await Promise.all([
      readSourceCoverageProposal(context, workspace, preselection), readReviewTrail(context, workspace),
    ]);
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect("/login");
    if (error instanceof ApiError && [400, 403, 404].includes(error.status)) notFound();
    throw error;
  }
  const scope = { actorId: context.userId, tenantId: context.tenantId, versionId: workspace.versionId };
  return <div className={reading.page}>
    <PageHeader className={reading.header}
      breadcrumbs={[
        { label: "Affaires", href: "/dashboard/affaires" },
        ...trail,
        { label: "Référence CCTP", href: `/dashboard/estimates/${workspace.versionId}/source-review` },
      ]}
      title="Exigences du CCTP" />
    <SourceCoverageWorkspace key={`${scope.tenantId}:${scope.actorId}:${scope.versionId}`} scope={scope} initialWorkspace={workspace} proposal={proposal} />
  </div>;
}
