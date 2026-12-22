import { z } from "zod";
import { ApiError } from "@/lib/http/api-response";
import { requireEstimateEngineVersion, usesPerUnitLabor } from "@/lib/estimates/engine/capabilities";
import { normalizeEstimateCurrency } from "@/lib/money";
import { getAuthenticatedContext } from "@/lib/estimates/server-context";
import { assertEstimateVersionUnchanged, readAllEstimateItems } from "@/lib/estimates/read-all-items-server";
import { listEstimateImportSources } from "@/lib/estimates/section-copy-read-server";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { sameEstimateVersionToken } from "@/lib/estimates/version-token";
import { reviewVersionFor } from "@/lib/estimates/review/server";
import { frozenSale, historicalVersions, saleSubjects, type SaleSubject } from "@/lib/estimates/review/sales-history";

import type { PastSale, SaleQuery } from "./contract";

export const saleRequest = z.strictObject({
  projectId: z.uuid(), versionId: z.uuid(), subjectId: z.uuid(), token: z.iso.datetime({ offset: true }),
  owner: z.strictObject({ userId: z.uuid(), tenantId: z.uuid() }),
});

export async function saleTarget({ owner, versionId, projectId, subjectId, token }: SaleQuery) {
  const member = await getAuthenticatedContext();
  const { supabase, tenantId } = member;
  if (owner.userId !== member.userId || owner.tenantId !== tenantId || !canWriteEstimateWorkflows(member.tenantRole)) return null;
  const { version, project } = await reviewVersionFor(member, versionId);
  const currency = normalizeEstimateCurrency(version.currency);
  if (!currency || project.is_archived || version.project_id !== projectId || version.status !== "draft" ||
      !usesPerUnitLabor(requireEstimateEngineVersion(version)) || !sameEstimateVersionToken(token, version.updated_at)) return null;
  const unreadable = new Set<string>();
  const items = await readAllEstimateItems({ supabase, tenantId, versionId: version.id, sizeHint: version, fresh: true, unreadableOfferChoiceIds: unreadable });
  const target = saleSubjects(items, unreadable).find(subject => subject.id === subjectId);
  return { member, version, currency, items, target };
}

export type Context = NonNullable<Awaited<ReturnType<typeof saleTarget>>>;

export async function pastSales({ member, version, currency }: Context, target: SaleSubject, statuses: ("sent" | "accepted")[]) {
  const { supabase, tenantId } = member;
  const { project_id: projectId, id: versionId } = version;
  const listed = await listEstimateImportSources({ exclude_version_id: versionId }, true);
  const versions = statuses.flatMap(status =>
    historicalVersions(listed.items, projectId, status).map(entry => ({ ...entry, status })));
  const references: PastSale[] = [];
  let partial = false;
  // Bound work per click. An incomplete search must never produce a representative median.
  const deadline = Date.now() + 15_000;
  for (let i = 0; i < versions.length; i += 4) {
    if (Date.now() > deadline) { partial = true; break; }
    await Promise.all(versions.slice(i, i + 4).map(async entry => {
      try {
        const { version: source, project: affair } = await reviewVersionFor(member, entry.id);
        if (source.project_id === projectId || source.project_id !== entry.project_id || affair.is_archived ||
            source.status !== entry.status || !usesPerUnitLabor(requireEstimateEngineVersion(source)) ||
            source.contractor_role !== version.contractor_role || source.variant_label?.trim() ||
            normalizeEstimateCurrency(source.currency) !== currency) return;
        if (source.calc_snapshot_content_revision == null || source.calc_snapshot_content_revision !== source.content_revision ||
            !source.calc_snapshot_context || !source.date_devis) return;
        const unreadableSource = new Set<string>();
        const rows = await readAllEstimateItems({ supabase, tenantId, versionId: source.id, sizeHint: source, fresh: true,
          unreadableOfferChoiceIds: unreadableSource });
        const sale = frozenSale(rows, target.key, unreadableSource);
        await assertEstimateVersionUnchanged({ supabase, version: source });
        if (sale) references.push({ ...sale, status: entry.status, project: affair.name, number: entry.version_number,
          version: source.id, date: source.date_devis });
      } catch (error) {
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return;
        partial = true;
      }
    }));
  }
  references.sort((a, b) => b.date.localeCompare(a.date) || a.version.localeCompare(b.version));
  return { references, partial };
}

export function checkCurrent({ member, version }: Context) {
  return assertEstimateVersionUnchanged({ supabase: member.supabase, version });
}
