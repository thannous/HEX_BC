import { notFound, redirect } from "next/navigation";
import { EstimateTimeline } from "@/components/estimates/EstimateTimeline";
import { isAssistantEnabled } from "@/lib/assistant/model";
import { resolveEstimateEngineVersionForDisplay } from "@/lib/estimates/calc-engine-version";
import { findV3TaxRateIssues } from "@/lib/estimates/v3-tax-policy";
import { buildEstimateSynthesis } from "@/lib/estimates/estimate-synthesis";
import { preliminaryOffer } from "@/lib/estimates/preliminary";
import { assertEstimateVersionUnchanged } from "@/lib/estimates/read-all-items-server";
import { readEditorVersionAccess } from "@/lib/estimates/request-version-access";
import { estimateLinesInOrder } from "@/lib/estimates/send-blockers";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { getEstimateSendGating } from "@/lib/estimates/version-lifecycle-server";
import { listEstimateProjectVersions } from "@/lib/estimates/version-list-server";
import { estimateVersionParam } from "@/lib/estimates/version-param";
import { getEstimateVersionDetails } from "@/lib/estimates/version-read-server";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { normalizeEstimateCurrency } from "@/lib/money";
import { Synthesis } from "@/components/estimates/synthese/Synthesis";

export const metadata = { title: "Synthèse avant envoi" };

export default async function SynthesisPage({ params }: { params: Promise<{ versionId: string }> }) {
  const versionId = await estimateVersionParam(params);
  const { supabase, tenantId, tenantRole, userId } = await getAuthenticatedContext();
  if (!canWriteEstimateWorkflows(tenantRole)) notFound();
  const access = await readEditorVersionAccess(versionId).catch(() => null);
  if (!access) notFound();
  if (access.version.status !== "draft") redirect(`/dashboard/estimates/${versionId}`);

  const [source, check, history] = await Promise.all([
    getEstimateVersionDetails(versionId, { includeExportCalculationContext: true, includeEditorTaxRates: true }),
    getEstimateSendGating(versionId, { rereadRevision: true }).catch(() => null),
    listEstimateProjectVersions({
      projectId: access.version.project_id, page: 1, pageSize: 20, anchorVersionId: versionId,
    }),
  ]);
  const { version } = source;
  if (version.status !== "draft") redirect(`/dashboard/estimates/${versionId}`);
  await assertEstimateVersionUnchanged({ supabase, version });
  const project = version.estimate_projects;
  const gating = check?.gating;
  const fresh = gating?.draft && gating.versionUpdatedAt === version.updated_at &&
    access.version.updated_at === version.updated_at && access.version.content_revision === version.content_revision;
  const flag = ({ item_ids, ...data }: NonNullable<typeof gating>["blockingFlags"][number]) =>
    ({ ...data, itemIds: [...item_ids] });

  return (
    <Synthesis
      key={version.id}
      projectId={version.project_id}
      versionId={version.id}
      versionNumber={version.version_number}
      preliminary={preliminaryOffer(version.exclusions).preliminary}
      projectName={project?.name ?? version.title ?? "Chiffrage"}
      customer={project?.client_name}
      reference={project?.estimate_reference}
      currency={normalizeEstimateCurrency(version.currency)}
      total={version.total_ht_cents}
      summary={buildEstimateSynthesis(source)}
      taxIssues={source.allowed_tax_rates_bp ? findV3TaxRateIssues(version, source.items, source.allowed_tax_rates_bp) : []}
      checks={fresh ? { blocking: gating.blockingFlags.map(flag), warnings: gating.warningFlags.map(flag) } : null}
      review={resolveEstimateEngineVersionForDisplay(version) === 3 ? {
        owner: { userId, tenantId }, token: version.updated_at,
        assistant: process.env.MERGEONE_WEBMCP === "1" || isAssistantEnabled(),
      } : null}
      lines={estimateLinesInOrder(source.items)}
    >
      <EstimateTimeline currentVersionId={versionId} versions={history.items}
        pagination={history.pagination} />
    </Synthesis>
  );
}
