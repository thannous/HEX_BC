import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { requireAffaireAccess, type AffaireAccess } from "@/lib/affaires/access-server";
import { badRequest, conflict, forbidden, notFound, unprocessableEntity } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { takeoffModuleDefault } from "@/lib/takeoff/feature-flags";
import { getAuthenticatedTakeoffContext } from "@/lib/takeoff/job-read-server";
import {
  PLAN_SHAPE_EDIT_REFUSALS,
  PLAN_SHAPE_KINDS,
  planShapeCommandSchema,
  planShapeEditRefusal,
  planShapeEditResultSchema,
  type PlanShapeEditRefusal,
  type PlanShapeEditResult,
  type PlanShapeReadOnlyReason,
  type PlanShapesView,
} from "@/lib/takeoff/plan-shapes/contracts";
import { planTracePageSchema } from "@/lib/takeoff/plan-traces/contracts";
import { posteLabels } from "@/lib/takeoff/plan-traces/server";
import type { Database, Json } from "@/types/database";

/**
 * The shapes posed on a plan. The database's reader and command are the server's (executable by the service role only,
 * as every takeoff command that takes the server's module default): this server gives them the member and the tenant it
 * authenticated, and its default; they check the affaire's read rule, or its operator rule, for that member in that
 * tenant, the module, the copy, the revision, the postes and the limits under their locks
 * (public.read_takeoff_plan_shapes, public.edit_takeoff_plan_shapes). The names of authors and postes are read with the
 * member's own session. A shape carries no value: nothing here is a quantity.
 *
 * This data is the estimator's own mark-up: it never reaches the plan reader nor any model prompt.
 */

type Client = SupabaseClient<Database>;

const READ_FAILURE = "Impossible de lire les formes du plan.";
const EDIT_FAILURE = "Impossible d’enregistrer les formes du plan.";
const NOT_READABLE = "Les formes de ce plan ne sont pas lisibles dans cette affaire.";

const clientOf = (access: AffaireAccess) => access.context.supabase as unknown as Client;

/**
 * The operator rule of the database's command (private.can_access_takeoff_scope with write: an administrator of the
 * tenant, or the engineer who owns the affaire, never on an archived affaire), for what the screen offers; the command
 * checks it again under its locks.
 */
function readOnlyReason(access: AffaireAccess): PlanShapeReadOnlyReason | null {
  const { context, project } = access;
  if (project.is_archived) return "archived";
  return context.tenantRole === "admin" || (context.tenantRole === "engineer" && project.user_id === context.userId)
    ? null : "forbidden";
}

// What the database's reader gives.
const unit = z.number().finite().min(0).max(1);
const storedShapeSchema = z.object({
  id: z.string().uuid(),
  kind: z.enum(PLAN_SHAPE_KINDS),
  box: z.tuple([unit, unit, unit, unit]),
  label: z.string().nullable(),
  item_id: z.string().uuid().nullable(),
  created_by: z.string().uuid(),
  created_at: z.string(),
  changed_by: z.string().uuid().nullable(),
  changed_at: z.string().nullable(),
});
const storedSchema = z.object({
  plan_logical_id: z.string().uuid(),
  plan_content_sha256: z.string(),
  sent_item_ids: z.array(z.string().uuid()),
  removed_item_ids: z.array(z.string().uuid()),
  pages: z.array(z.object({
    page: z.number().int().min(1),
    revision: z.number().int().min(1),
    geometry: planTracePageSchema.shape.geometry,
    plan_file_id: z.string().uuid(),
    plan_generation: z.string().nullable(),
    shapes: z.array(storedShapeSchema),
  })),
});

async function memberNames(access: AffaireAccess, people: Iterable<string>) {
  const ids = [...new Set(people)];
  const names: Record<string, string> = {};
  if (!ids.length) return names;
  const { data, error } = await clientOf(access).from("profiles").select("id, full_name").in("id", ids);
  if (error) throw mapSupabaseError(error, "Impossible de lire les auteurs des formes.");
  for (const profile of data ?? []) if (profile.full_name?.trim()) names[profile.id] = profile.full_name.trim();
  return names;
}

/**
 * The shapes of one copy of a plan (its logical identity and the digest of its bytes), every page that has some: each
 * live shape with its poste and label, the linked postes whose plan was sent (their shapes are frozen) or that were
 * removed from the list, and whether this member may pose shapes. An affaire or a copy the member may not read is not
 * found. The screen keeps, for the poste shown, the shapes visiblePlanShapes gives.
 */
export async function readPlanShapes(projectId: string, query: { planLogicalId: string; planContentSha256: string;
  itemId?: string | null }): Promise<PlanShapesView> {
  await getAuthenticatedTakeoffContext();
  const access = await requireAffaireAccess(projectId, "read");
  const planLogicalId = query.planLogicalId.toLowerCase();
  const digest = query.planContentSha256.toLowerCase();
  const itemId = query.itemId?.toLowerCase() ?? null;
  const { data, error } = await createServiceRoleClient().rpc("read_takeoff_plan_shapes", {
    p_tenant_id: access.context.tenantId, p_actor_id: access.context.userId, p_project_id: access.project.id,
    p_plan_logical_id: planLogicalId, p_plan_content_sha256: digest, p_module_default: takeoffModuleDefault(),
  });
  if (error) throw mapSupabaseError(error, READ_FAILURE);
  if (data === null) throw notFound(NOT_READABLE, undefined, "TAKEOFF_SHAPES_NOT_FOUND");
  const parsed = storedSchema.safeParse(data);
  if (!parsed.success) throw new Error("Formes du plan illisibles en base.");
  const pages = parsed.data.pages.map((entry) => ({
    page: entry.page,
    revision: entry.revision,
    planFileId: entry.plan_file_id,
    planGeneration: entry.plan_generation,
    geometry: entry.geometry,
    shapes: entry.shapes.map((shape) => ({
      id: shape.id,
      kind: shape.kind,
      box: shape.box,
      label: shape.label,
      itemId: shape.item_id?.toLowerCase() ?? null,
      createdBy: shape.created_by,
      createdAt: shape.created_at,
      changedBy: shape.changed_by,
      changedAt: shape.changed_at,
    })),
  }));
  const shapes = pages.flatMap((entry) => entry.shapes);
  const reason = readOnlyReason(access);
  const [names, postes] = await Promise.all([
    memberNames(access, shapes.flatMap((shape) => [shape.createdBy, ...(shape.changedBy ? [shape.changedBy] : [])])),
    posteLabels(access, shapes.flatMap((shape) => (shape.itemId ? [shape.itemId] : []))),
  ]);
  return {
    planLogicalId,
    planContentSha256: digest,
    itemId,
    pages,
    sentItemIds: parsed.data.sent_item_ids.map((id) => id.toLowerCase()),
    removedItemIds: parsed.data.removed_item_ids.map((id) => id.toLowerCase()),
    edit: { allowed: reason === null, reason },
    viewerId: access.context.userId,
    names,
    postes,
  };
}

function refusalError(code: PlanShapeEditRefusal) {
  const message = PLAN_SHAPE_EDIT_REFUSALS[code];
  switch (code) {
    case "TAKEOFF_SHAPES_FORBIDDEN":
    case "TAKEOFF_SHAPES_DISABLED":
      return forbidden(message, undefined, code);
    case "TAKEOFF_SHAPES_PLAN_NOT_FOUND":
    case "TAKEOFF_SHAPES_ITEM_NOT_FOUND":
    case "TAKEOFF_SHAPES_SHAPE_NOT_FOUND":
      return notFound(message, undefined, code);
    case "TAKEOFF_SHAPES_INTENT_CONFLICT":
    case "TAKEOFF_SHAPES_SHAPE_CONFLICT":
    case "TAKEOFF_SHAPES_PAGE_GEOMETRY_CONFLICT":
    case "TAKEOFF_SHAPES_PLAN_SENT":
    case "TAKEOFF_SHAPES_ITEM_REMOVED":
      return conflict(message, undefined, code);
    default:
      return badRequest(message, undefined, code);
  }
}

/**
 * A command on one page: checked here (the page descriptor, every box and label), the right first, then the database's
 * command for the member and the tenant authenticated, which decides everything again under its locks. A stale revision is an answer
 * (« stale »), not an error: the screen reloads the page.
 */
export async function editPlanShapes(projectId: string, input: unknown): Promise<PlanShapeEditResult> {
  // Who asks first: a caller without a session learns nothing of what a command must hold.
  await getAuthenticatedTakeoffContext();
  const command = planShapeCommandSchema.safeParse(input);
  if (!command.success) {
    const issue = command.error.issues.find((entry) => entry.code === "custom");
    throw unprocessableEntity(issue?.message ?? PLAN_SHAPE_EDIT_REFUSALS.TAKEOFF_SHAPES_INVALID, undefined, "TAKEOFF_SHAPES_INVALID");
  }
  const access = await requireAffaireAccess(projectId, "read");
  // A member who may not operate is refused before the command; the command checks the right again.
  if (readOnlyReason(access) !== null) throw refusalError("TAKEOFF_SHAPES_FORBIDDEN");
  const { data, error } = await createServiceRoleClient().rpc("edit_takeoff_plan_shapes", {
    p_tenant_id: access.context.tenantId, p_actor_id: access.context.userId, p_project_id: access.project.id,
    p_command: command.data as unknown as Json, p_module_default: takeoffModuleDefault(),
  });
  if (error) {
    const refusal = planShapeEditRefusal(error.message);
    throw refusal ? refusalError(refusal) : mapSupabaseError(error, EDIT_FAILURE);
  }
  const result = planShapeEditResultSchema.safeParse(data);
  if (!result.success) throw new Error("Réponse illisible de l’enregistrement des formes.");
  return result.data;
}
