import type { z } from "zod";

import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import {
  planTraceEditResultSchema,
  planTracesViewSchema,
  type PlanTraceCommand,
} from "@/lib/takeoff/plan-traces/api-contracts";

/**
 * The screen's calls to the tracés of an affaire, each answer checked against its contract. A refusal keeps its
 * code and status: the screen words it from the code (PLAN_TRACE_EDIT_REFUSALS), never from a database's text. A stale
 * revision is an answer (« stale »): the screen reads the page again and replays the gesture on it, under a new
 * intention key.
 */

const READ_FAILURE = "Impossible de lire les tracés du plan.";
const WRITE_FAILURE = "Impossible d’enregistrer les tracés du plan.";

// Every call of the tracés, the command included, reads past the browser's cache.
const call = <T>(path: string, init: RequestInit, schema: z.ZodType<T>, failure: string, timeoutMs: number) =>
  callTakeoffApi(path, { cache: "no-store", ...init }, schema, failure, timeoutMs);

export type PlanTracesClient = ReturnType<typeof createPlanTracesClient>;

export function createPlanTracesClient(projectId: string) {
  const base = `/api/affaires/${encodeURIComponent(projectId)}/takeoff/plan-traces`;
  return {
    /** Every page of one copy of a plan with its tracés and their values, and what the member may do for the poste shown. */
    read(input: { planLogicalId: string; planContentSha256: string; itemId?: string | null;
      probe?: { page: number; planFileId: string; geometry: PlanTraceCommand["page"]["geometry"] } | null }) {
      const query = new URLSearchParams({ plan: input.planLogicalId, empreinte: input.planContentSha256 });
      if (input.itemId) query.set("poste", input.itemId);
      // A page with no tracé yet, as the screen shows it: its size and its own scale come with the read.
      if (input.probe) {
        query.set("page", String(input.probe.page));
        query.set("fichier", input.probe.planFileId);
        query.set("geometrie", JSON.stringify(input.probe.geometry));
      }
      return call(`${base}?${query}`, { method: "GET" }, planTracesViewSchema, READ_FAILURE, TAKEOFF_READ_REQUEST_TIMEOUT_MS);
    },
    /** A command on one page; the same intention key with the same content is a replay. */
    edit(command: PlanTraceCommand) {
      return call(base, { method: "POST", body: JSON.stringify(command) }, planTraceEditResultSchema, WRITE_FAILURE,
        TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
    },
  };
}
