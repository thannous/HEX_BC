import "server-only";

import { z } from "zod";

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import type { StoredVerticalRegister } from "@/lib/takeoff/vertical-register";
import type { PosteVerticalQualifiers } from "@/lib/takeoff/vertical-register-poste";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";

/**
 * What the poste's « Liaisons verticales » tool reads (lot 2b), under the member's session and in the active company:
 * whether the affaire's rubric holds a vertical, and, when the tool opens, the rubric (2a's reader) with the poste's
 * qualifiers from the affaire's current list. Nothing here writes: the quantity goes through the review command's entry.
 */

const inputSchema = z.object({ projectId: z.uuid(), itemId: z.uuid() });
const READ_FAILED = "Impossible de lire les liaisons verticales de l’affaire.";

/** How many verticals the affaire's rubric holds: the tool is offered on a poste only when it holds one. */
export async function countTakeoffVerticals(input: { projectId: string }): Promise<number> {
  const projectId = z.uuid().parse(input.projectId);
  const context = await getAuthenticatedContext();
  await assertPreparationProjectAccess(context, projectId);
  const { count, error } = await context.supabase.from("takeoff_verticals").select("id", { count: "exact", head: true })
    .eq("tenant_id", context.tenantId).eq("project_id", projectId);
  if (error || count === null) throw mapSupabaseError(error ?? { code: "UNKNOWN", message: "count missing" }, READ_FAILED);
  return count;
}

const qualifierText = z.string().trim().min(1).optional().catch(undefined);
const qualifiersSchema = z.object({ network: qualifierText, material: qualifierText, diameter: qualifierText }).catch({});

/** The poste's network, material and diameter as its entry of the affaire's current list states them; none when absent. */
async function readPosteQualifiers(context: Awaited<ReturnType<typeof getAuthenticatedContext>>, projectId: string, itemId: string):
  Promise<PosteVerticalQualifiers> {
  const { data: latest, error } = await context.supabase.from("takeoff_list_revisions").select("id")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).order("revision", { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILED);
  if (!latest) return {};
  const { data: entry, error: entryError } = await context.supabase.from("takeoff_list_revision_entries").select("qualifiers")
    .eq("revision_id", latest.id).eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("item_id", itemId).maybeSingle();
  if (entryError) throw mapSupabaseError(entryError, READ_FAILED);
  const { network, material, diameter } = qualifiersSchema.parse(entry?.qualifiers ?? {});
  return { network: network ?? null, material: material ?? null, diameter: diameter ?? null };
}

/** The rubric as stored now (one snapshot with its levels) and the poste's qualifiers, for the tool's dialog. */
export async function loadPosteVerticalRegister(input: { projectId: string; itemId: string }):
  Promise<{ register: StoredVerticalRegister; qualifiers: PosteVerticalQualifiers }> {
  const { projectId, itemId } = inputSchema.parse(input);
  const register = await loadTakeoffVerticalRegister({ projectId });
  const context = await getAuthenticatedContext();
  const { revision, stack_revision, levels, shafts, verticals } = register;
  return { register: { revision, stack_revision, levels, shafts, verticals }, qualifiers: await readPosteQualifiers(context, projectId, itemId) };
}
