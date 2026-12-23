import "server-only";

import { mapSupabaseError } from "@/lib/http/api-response";
import { mayOperate } from "@/lib/takeoff/count-marks-server";
import { objectReadingError, openObjectReading, recordedPlan } from "./access-server";
import type { ObjectSheet } from "./sheet";

/** The plan the screen opens on: the very bytes a reading would send, those the latest analysis or hand measure recorded. */
export async function readObjectSheet(projectId: string, planFileId: string): Promise<ObjectSheet> {
  const access = await openObjectReading(projectId, "read"), { context, project } = access;
  const [file, recorded] = await Promise.all([
    context.supabase.from("plan_files").select("file_name, page_count, plan_sets!inner(project_id)")
      .eq("tenant_id", context.tenantId).eq("plan_sets.project_id", project.id).eq("id", planFileId).maybeSingle(),
    recordedPlan(access, planFileId).catch((error: unknown) => {
      if ((error as { code?: string }).code === "TAKEOFF_OBJECTS_PLAN_UNKNOWN") return null;
      throw error;
    }),
  ]);
  if (file.error) throw mapSupabaseError(file.error, "Impossible de lire ce plan.");
  if (!file.data) throw objectReadingError("TAKEOFF_OBJECTS_NOT_FOUND");
  return { planFileId, name: file.data.file_name, pageCount: file.data.page_count, projectName: project.name, canWrite: mayOperate(access),
    plan: recorded && { jobId: recorded.job_id, key: recorded.plan_logical_id, sha256: recorded.plan_content_sha256 } };
}
