import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { SourceReferenceWorkspace } from "@/components/estimates/source-reference/SourceReferenceWorkspace";
import { readReviewTrail, readSourceReferenceDocuments } from "@/components/estimates/source-reference/source-reference-server";
import reading from "@/components/estimates/estimate-reading.module.css";
import { PageHeader } from "@/components/layout/page-header";
import { buttonVariants } from "@/components/ui/button";
import { getAuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { ApiError } from "@/lib/http/api-response";
import { readSourceReferenceReview } from "@/lib/estimates/source-reference-review";

export default async function SourceReferencePage({ params, searchParams }: Readonly<{
  params: Promise<{ versionId: string }>;
  searchParams: Promise<{ documentsPage?: string | string[] }>;
}>) {
  const { versionId } = await params;
  const { documentsPage } = await searchParams;
  const page = documentsPage === undefined ? 1 : typeof documentsPage === "string" && /^[1-9]\d{0,3}$/.test(documentsPage) ? Number(documentsPage) : null;
  if (page === null) notFound();

  let context;
  let review;
  try {
    context = await getAuthenticatedTenantContext();
    // This RPC authorizes the review before any project/document lookup. Director
    // readers do not depend on the narrower intake or editor permissions.
    review = await readSourceReferenceReview({ versionId });
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) redirect("/login");
    if (error instanceof ApiError && [400, 403, 404].includes(error.status)) notFound();
    throw error;
  }
  const [documents, trail] = await Promise.all([
    readSourceReferenceDocuments(context, review, page)
      .catch(() => ({ items: [], page, hasNext: false, state: "error" as const })),
    readReviewTrail(context, review),
  ]);
  const scope = { actorId: context.userId, tenantId: context.tenantId, versionId: review.versionId };
  return (
    <div className={reading.page}>
      <PageHeader className={reading.header}
        breadcrumbs={[
          { label: "Affaires", href: "/dashboard/affaires" },
          ...trail,
        ]}
        title="Référence CCTP"
        actions={<Link href={`/dashboard/estimates/${review.versionId}/source-review/requirements`} prefetch={false} className={buttonVariants({ variant: "outline" })}>Exigences du CCTP</Link>} />
      <SourceReferenceWorkspace key={`${scope.tenantId}:${scope.actorId}:${scope.versionId}`} scope={scope}
        initialReview={review} documents={documents} canReplay={context.tenantRole === "admin" || context.tenantRole === "engineer"} />
    </div>
  );
}
