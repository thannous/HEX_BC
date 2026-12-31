import { notFound, redirect } from "next/navigation";

import { requireEstimateEngineVersion, usesSaleCoefficients } from "@/lib/estimates/engine/capabilities";
import { CounterStudy } from "@/components/estimates/counter-study/CounterStudy";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { readEditorVersionAccess } from "@/lib/estimates/request-version-access";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { estimateVersionParam } from "@/lib/estimates/version-param";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { normalizeEstimateCurrency } from "@/lib/money";

export const metadata = { title: "Contre-étude du devis" };

export default async function CounterStudyPage({ params }: { params: Promise<{ versionId: string }> }) {
  const versionId = await estimateVersionParam(params);
  const { tenantId, tenantRole, supabase } = await getAuthenticatedContext();
  if (!canWriteEstimateWorkflows(tenantRole)) notFound();
  const access = await readEditorVersionAccess(versionId).catch(() => null);
  if (!access) notFound();
  const { version, project } = access;
  // Match the saved draft summary on the detail page. Legacy drafts use live amounts.
  if (version.status !== "draft" || !usesSaleCoefficients(requireEstimateEngineVersion(version)))
    redirect(`/dashboard/estimates/${version.id}`);
  const currency = normalizeEstimateCurrency(version.currency);
  if (!currency) notFound();

  const items = await readAllEstimateItems({ supabase, tenantId, versionId, revision: version });
  await assertEstimateVersionUnchanged({ supabase, version });
  // No supplier, tenant or private source metadata crosses this client boundary.
  return (
    <CounterStudy
      key={version.id + ":" + version.content_revision}
      estimate={{
        id: version.id,
        revision: version.content_revision,
        name: project.name,
        currency,
        total: version.total_ht_cents,
        items: items.map(
          ({
            id,
            parent_id,
            position,
            item_type,
            pricing_status,
            title,
            quantity,
            unit_code,
            pu_ht_cents,
            line_total_ht_cents,
          }) => ({
            id,
            parent_id,
            position,
            item_type,
            pricing_status,
            title,
            quantity,
            unit_code,
            pu_ht_cents,
            line_total_ht_cents,
          }),
        ),
      }}
    />
  );
}
