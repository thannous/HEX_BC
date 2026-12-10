import type { z } from "zod";

import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import {
  planShapeEditResultSchema,
  planShapesViewSchema,
  type PlanShapeCommand,
} from "@/lib/takeoff/plan-shapes/contracts";

/**
 * The screen's calls to the shapes of an affaire, each answer checked against its contract. A refusal keeps its code and
 * status: the screen words it from the code (PLAN_SHAPE_EDIT_REFUSALS), never from a database's text. A stale revision is
 * an answer (« stale »): the screen reads the page again and replays the gesture on it, under a new intention key.
 */

const READ_FAILURE = "Impossible de lire les formes du plan.";
const WRITE_FAILURE = "Impossible d’enregistrer les formes du plan.";

// Every call of the shapes, the command included, reads past the browser's cache.
const call = <T>(path: string, init: RequestInit, schema: z.ZodType<T>, failure: string, timeoutMs: number) =>
  callTakeoffApi(path, { cache: "no-store", ...init }, schema, failure, timeoutMs);

export type PlanShapesClient = ReturnType<typeof createPlanShapesClient>;

export function createPlanShapesClient(projectId: string) {
  const base = `/api/affaires/${encodeURIComponent(projectId)}/takeoff/plan-shapes`;
  return {
    /** Every page of one copy of a plan with its live shapes, and what the member may do. */
    read(input: { planLogicalId: string; planContentSha256: string; itemId?: string | null }) {
      const query = new URLSearchParams({ plan: input.planLogicalId, empreinte: input.planContentSha256 });
      if (input.itemId) query.set("poste", input.itemId);
      return call(`${base}?${query}`, { method: "GET" }, planShapesViewSchema, READ_FAILURE, TAKEOFF_READ_REQUEST_TIMEOUT_MS);
    },
    /** A command on one page; the same intention key with the same content is a replay. */
    edit(command: PlanShapeCommand) {
      return call(base, { method: "POST", body: JSON.stringify(command) }, planShapeEditResultSchema, WRITE_FAILURE,
        TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
    },
  };
}
