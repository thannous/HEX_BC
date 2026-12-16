import "server-only";

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { after } from "next/server";

import { assertLocalChatGptHost } from "@/lib/ai/chatgpt-local-auth";
import { persistTakeoffDispatchOutcome } from "@/lib/takeoff/dispatch-state";
import { getTakeoffLevelCProcessingConfigForTenant } from "@/lib/takeoff/feature-flags";
import { deriveDeterministicJobId } from "@/lib/takeoff/job-creation-input";
import { resolvePlanSetSourceFile } from "@/lib/takeoff/job-creation-repository";
import type { TakeoffPlanLaunchManifest } from "@/lib/takeoff/launch-request";
import { runLocalTakeoffAttempts } from "@/lib/takeoff/local-dispatch";
import { getTakeoffPromptVersion } from "@/lib/takeoff/prompts";
import type { Database, Json } from "@/types/database";

type Service = SupabaseClient<Database>;

/** The job a request admits: its unit's plan set and source, on the Mac of the mandate. */
export function launchJobPayload(jobId: string, planSetId: string, sourceFile: Awaited<ReturnType<typeof resolvePlanSetSourceFile>>, hostId: string) {
  return { id: jobId, plan_set_id: planSetId, source_file_name: sourceFile.sourceFileName, source_file_type: sourceFile.sourceFileType,
    source_file_size_bytes: sourceFile.sourceFileSizeBytes, prompt_version: getTakeoffPromptVersion("C"), execution_host_id: hostId } as unknown as Json;
}

/**
 * The jobs of a request of plans, one per unit in the recorded order: an identifier derived from the request (or the
 * command) and the unit, never from a name, a page or a digest alone; the plan's own source. The dossier's limits were
 * checked on all its plans when the request was sealed; each plan is checked again here on its own.
 */
export async function planUnitJobs(service: Service, input: {
  tenantId: string; planSetId: string; jobKey: string; manifest: TakeoffPlanLaunchManifest; hostId: string;
}) {
  const config = await getTakeoffLevelCProcessingConfigForTenant(input.tenantId, { supabase: service });
  const jobs: Array<{ id: string; launch_unit_key: string } & Record<string, unknown>> = [];
  for (const unit of input.manifest.units) {
    const id = deriveDeterministicJobId(input.tenantId, `${input.jobKey}:${unit.key}`);
    const sourceFile = await resolvePlanSetSourceFile({ supabase: service, tenantId: input.tenantId, planSetId: input.planSetId,
      jobId: id, maxPages: config.maxPdfPages, selectedFileIds: unit.plans });
    jobs.push({ ...(launchJobPayload(id, input.planSetId, sourceFile, input.hostId) as Record<string, unknown>), id, launch_unit_key: unit.key });
  }
  return { manifest: input.manifest, jobs };
}

/**
 * The start of a request's jobs on this Mac, for both admissions: from a gesture (its address checked) or from the
 * Mac's own loop (no request): it runs after the response when there is one, at once otherwise, and the dispatch of each
 * job is recorded either way (the activity shows it). A request of plans hands its units to the Mac's dispatcher, which
 * reads them one at a time in their recorded order.
 */
export async function dispatchLaunchRequestJobs(input: { jobIds: string[]; host?: string | null; protocol?: string | null }) {
  if (input.host !== undefined) assertLocalChatGptHost(input.host, input.protocol);
  const correlationId = randomUUID();
  const run = () => runLocalTakeoffAttempts({ jobId: input.jobIds[0], correlationId, trigger: "create" });
  // Each receipt updates the job row. The dispatcher skips locked rows, so finish these writes before waking it.
  for (const jobId of input.jobIds) {
    await persistTakeoffDispatchOutcome({ jobId, trigger: "create",
      result: { triggered: true, correlationId, statusCode: 202, outcome: "accepted" } });
  }
  try {
    after(run);
  } catch {
    void run();
  }
}
