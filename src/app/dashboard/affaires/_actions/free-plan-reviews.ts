"use server";

import { z } from "zod";
import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { readAllRows, readAllRowsInChunks } from "@/lib/supabase/read-all";
import { runSafeTakeoffAction } from "@/lib/takeoff/action-errors-server";
import { isControlPending } from "@/lib/takeoff/control-hold";
import { takeoffArrivalReview } from "@/lib/takeoff/arrival-selection";
import { assertTakeoffEnabledForPolledRead } from "@/lib/takeoff/feature-flags";
import { estimateLineTakeoffItemIds } from "@/lib/takeoff/page-contributions";
import { readEstimateOutline } from "@/lib/takeoff/estimate-outline-server";
import { reviewDecisions } from "@/lib/takeoff/review-decisions";

export async function freePlanReviewsAction(projectId: string, versionId?: string) {
  return runSafeTakeoffAction(async () => {
    const { context: { tenantId, userId, supabase } } = await requireAffaireAccess(z.uuid().parse(projectId), "read");
    await assertTakeoffEnabledForPolledRead(tenantId, { supabase, failedRead: () => new Error("Métré indisponible.") });
    const contributions = new Set<string>();
    if (versionId) {
      const version = await supabase.from("estimate_versions").select("id").eq("tenant_id", tenantId)
        .eq("project_id", projectId).eq("id", z.uuid().parse(versionId)).maybeSingle();
      if (!version.data) return [];
      const lines = await readAllRows(() => supabase.from("estimate_items")
        .select("id,source_job_id,source_metadata", { count: "exact" }).eq("tenant_id", tenantId)
        .eq("version_id", versionId).eq("source_provider", "takeoff"));
      if (lines.error) throw lines.error;
      for (const line of lines.data ?? []) {
        for (const id of estimateLineTakeoffItemIds(line.source_metadata, line.source_job_id)) contributions.add(id);
      }
      if (!contributions.size) return [];
    }
    const jobs = await readAllRows(() => supabase.from("takeoff_jobs")
      .select("id,launch_request_id,launch_unit_key,estimate_version_id,source_file_name,created_at", { count: "exact" })
      .eq("tenant_id", tenantId).eq("project_id", projectId).neq("execution_provider", "hand")
      .in("status", ["completed", "applied"]).order("created_at", { ascending: false }));
    if (jobs.error) throw jobs.error;
    const requests = await readAllRowsInChunks([...new Set((jobs.data ?? []).flatMap(j => j.launch_request_id ? [j.launch_request_id] : []))],
      ids => supabase.from("takeoff_launch_requests").select("id", { count: "exact" })
        .eq("project_id", projectId).eq("tenant_id", tenantId).is("item_list_revision_id", null).in("id", ids));
    if (requests.error) throw requests.error;
    const free = new Set(requests.data?.map(r => r.id));
    const seen = new Set<string>();
    const selected = (jobs.data ?? []).filter(job => {
      if (!job.launch_request_id || !free.has(job.launch_request_id)) return false;
      if (versionId || !job.launch_unit_key?.startsWith("plan:")) return true;
      if (seen.has(job.launch_unit_key)) return false;
      seen.add(job.launch_unit_key);
      return true;
    });
    if (!selected.length) return [];
    const items = await readAllRowsInChunks(selected.map(j => j.id), ids => supabase.from("takeoff_items")
      .select("id,job_id,source_file_name,is_verified,is_excluded,exclusion_reason,metadata,rules_stale", { count: "exact" })
      .eq("tenant_id", tenantId).in("job_id", ids));
    if (items.error) throw items.error;
    const byJob = Map.groupBy(items.data ?? [], i => i.job_id);
    const decisions = new Map<string, number>();
    if (!versionId) {
      const read = new Set<string>();
      for (const job of selected) {
        if (read.has(job.id)) continue;
        const outline = await readEstimateOutline(projectId, { kind: "job", id: job.id }, tenantId + ":" + userId);
        for (const id of [job.id, ...outline.reviewedPlans?.map(p => p.job) ?? []]) {
          read.add(id);
          decisions.set(id, reviewDecisions(outline, id).filter(row => !row.reviewed).length);
        }
      }
    }
    return selected.flatMap(job => {
      const rows = (byJob.get(job.id) ?? []).filter(item => !versionId || contributions.has(item.id));
      const extra = decisions.get(job.id) ?? 0;
      const pending = rows.filter(item => item.is_excluded ? isControlPending(item) || !!takeoffArrivalReview(item) : !item.is_verified || item.rules_stale).length + extra;
      if (versionId && !pending) return [];
      return [{ id: job.id, version: job.estimate_version_id, name: rows[0]?.source_file_name ?? job.source_file_name ?? "Lecture libre",
        total: rows.length + extra, pending }];
    });
  }, "Lecture des métrés momentanément indisponible.");
}
