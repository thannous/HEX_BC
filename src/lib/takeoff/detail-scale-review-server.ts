import "server-only";

import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { AuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import { detailScaleReasonSchema, type DetailScaleWarning } from "@/lib/takeoff/review-context-contracts";
import { detailScaleMatches, hasOverviewDrawing, type DetailScalePage } from "@/lib/takeoff/rules/detail-scale";
import { takeoffPlanLevel, TakeoffSendContextSchema, takeoffSendPlanLevels } from "@/lib/takeoff/rules/recompute-server";
import { lengthWithin, type OverlapLine } from "@/lib/takeoff/rules/zone-overlap";
import type { TakeoffJobDetailResponse } from "@/lib/takeoff/types";
import { VectorItemGeometrySchema } from "@/lib/takeoff/vectors/persistence";

const pageSelect = "id, job_id, plan_file_id, source_file_name, source_page, level:reading->location->>level, scale:reading->scale, rule_anchors";
const statuses = ["completed", "applied"] as const;
const geometryKinds = ["network", "insulation"] as const;
const centrelineSchema = VectorItemGeometrySchema.pick({ segments_m: true });

async function readVersionPeerIds({ supabase, tenantId }: AuthenticatedTakeoffContext, versionId: string) {
  const jobs = () => supabase.from("takeoff_jobs").select("id", { count: "exact" })
    .eq("tenant_id", tenantId).in("status", statuses);
  const [direct, links] = await Promise.all([
    readAllRows(() => jobs().eq("estimate_version_id", versionId)),
    readAllRows(() => supabase.from("takeoff_version_links").select("id, takeoff_job_id", { count: "exact" })
      .eq("tenant_id", tenantId).eq("target_version_id", versionId)),
  ]);
  if (direct.error) throw direct.error;
  if (links.error) throw links.error;
  const linked = await readAllRowsInChunks((links.data ?? []).map(link => link.takeoff_job_id),
    ids => jobs().in("id", ids));
  if (linked.error) throw linked.error;
  return [...(direct.data ?? []), ...(linked.data ?? [])].map(peer => peer.id);
}

/** Read the same peers as the destination comparison, with the member's vector-page RLS. */
export async function readDetailScaleWarnings(auth: AuthenticatedTakeoffContext,
  job: Pick<TakeoffJobDetailResponse["job"], "id" | "status" | "estimate_version_id" | "project_id">): Promise<DetailScaleWarning[]> {
  if (job.status !== "completed" && job.status !== "applied") return [];
  const { supabase, tenantId } = auth;
  const readPages = async (ids: string[], onlyUnscaled: boolean) => {
    const result = await readAllRowsInChunks(ids, chunk => {
      const query = supabase.from("takeoff_vector_pages" as never).select(pageSelect as never, { count: "exact" })
        .eq("tenant_id" as never, tenantId as never).in("job_id" as never, chunk as never)
        .not("rule_anchors" as never, "is", null);
      return onlyUnscaled ? query.in("reading->scale->>reason" as never, detailScaleReasonSchema.options as never) : query;
    });
    if (result.error) throw result.error;
    return (result.data ?? []) as unknown as DetailScalePage[];
  };
  const own = await readPages([job.id], false);
  const { project_id: projectId, estimate_version_id: versionId } = job;
  if (!own.some(page => hasOverviewDrawing(page) && (page.level || (projectId && page.plan_file_id)))) return [];

  // The job itself was already authorized. Use the send's plan revisions and locations only for pages read by the member.
  const readSendContext = async (projectId: string) => {
    const { data, error } = await createServiceRoleClient().rpc("read_takeoff_send_context" as never, {
      p_tenant_id: tenantId, p_project_id: projectId, p_job_id: job.id, p_version_id: versionId,
    } as never);
    if (error) throw error;
    return TakeoffSendContextSchema.parse(data);
  };
  let sendContext = !versionId && projectId ? await readSendContext(projectId) : null;
  const peerIds = versionId ? await readVersionPeerIds(auth, versionId) : sendContext?.peers.map(peer => peer.job_id) ?? [];
  const peers = await readPages(peerIds.filter(id => id !== job.id), true);
  const pages = [...own, ...peers];
  if (versionId && projectId && pages.some(page => page.level === null && page.plan_file_id)) {
    sendContext = await readSendContext(projectId).catch(() => {
      console.error("takeoff.review.plan_levels_unavailable", { job_id: job.id });
      return null;
    });
  }
  const planLevels = sendContext ? takeoffSendPlanLevels(sendContext) : undefined;
  const matches = detailScaleMatches(job.id, pages.map(page => ({ ...page, level: page.level ?? takeoffPlanLevel(page, planLevels) })));
  const geometries = await readAllRowsInChunks(
    matches.map(match => match.vectorPageId),
    pageIds => supabase.from("takeoff_item_geometries" as never)
      .select("takeoff_item_id, vector_page_id, segments_m:geometry->segments_m" as never, { count: "exact" })
      .eq("tenant_id" as never, tenantId as never).eq("job_id" as never, job.id as never)
      .in("vector_page_id" as never, pageIds as never).in("geometry->>kind" as never, geometryKinds as never),
    { primaryKey: "takeoff_item_id" },
  );
  if (geometries.error) throw geometries.error;
  const byPage = new Map<string, OverlapLine[]>();
  for (const row of (geometries.data ?? []) as unknown as Array<{ takeoff_item_id: string; vector_page_id: string; segments_m: unknown }>) {
    const parsed = centrelineSchema.safeParse({ segments_m: row.segments_m });
    if (!parsed.success) continue;
    const lines = byPage.get(row.vector_page_id) ?? [];
    lines.push({ id: row.takeoff_item_id, segments: parsed.data.segments_m });
    byPage.set(row.vector_page_id, lines);
  }
  return matches.flatMap(({ overview, vectorPageId, details }) => {
    const lines = byPage.get(vectorPageId) ?? [];
    const warnings = new Map<string, DetailScaleWarning["details"][number]>();
    for (const { footprint, ...sheet } of details) {
      const itemIds = lines.filter(line => lengthWithin(line, footprint, 0) > 0).map(line => line.id);
      if (itemIds.length === 0) continue;
      const key = JSON.stringify(sheet);
      const existing = warnings.get(key);
      warnings.set(key, { ...sheet, item_ids: [...new Set([...(existing?.item_ids ?? []), ...itemIds])].sort() });
    }
    return warnings.size ? [{ overview, details: [...warnings.values()] }] : [];
  });
}
