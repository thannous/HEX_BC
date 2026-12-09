import "server-only";

import { z } from "zod";

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { ItemVerticalPart } from "@/lib/takeoff/item-table";
import { parseItemVerticalPart } from "@/lib/takeoff/item-vertical-part";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import type { StoredVerticalRegister } from "@/lib/takeoff/vertical-register";
import {
  posteVerticalMeasure, RUBRIC_POSTE_SENTENCES, rubricSelection, rubricView, verticalPartFacts, verticalPartKeys,
  type PosteVerticalQualifiers, type RubricScope, type VerticalPartFacts,
} from "@/lib/takeoff/vertical-register-poste";
import { loadTakeoffVerticalRegister } from "@/lib/takeoff/vertical-register-server";
import type { Json } from "@/types/database";

/**
 * What the poste's « Liaisons verticales » tool reads and writes, in the active company: whether the affaire's rubric
 * holds a vertical, and, when the tool opens, the rubric (2a's reader) with the poste's qualifiers from the affaire's
 * current list (lot 2b), both under the member's session; and the poste's vertical part (lot 2c), which the server
 * computes again from the rubric it reads and hands to the service-role writer (public.set_takeoff_item_vertical_part),
 * which decides the rights for the member and binds the figure to the rubric's generations under its locks.
 */

const inputSchema = z.object({ projectId: z.uuid(), itemId: z.uuid() });
const READ_FAILED = "Impossible de lire les liaisons verticales de l’affaire.";

/**
 * How many verticals the affaire's rubric holds (the tool is offered on a poste only when it holds one) and how many
 * active vertical parts its postes hold (in a plan's scope, whose line carries none, a poste's part is read only then: a
 * part stays to see and withdraw after the rubric lost its last vertical, or its poste changed unit).
 */
export async function countTakeoffVerticals(input: { projectId: string }): Promise<{ verticals: number; parts: number }> {
  const projectId = z.uuid().parse(input.projectId);
  const context = await getAuthenticatedContext();
  await assertPreparationProjectAccess(context, projectId);
  const [verticals, parts] = await Promise.all([
    context.supabase.from("takeoff_verticals").select("id", { count: "exact", head: true })
      .eq("tenant_id", context.tenantId).eq("project_id", projectId),
    context.supabase.from("takeoff_item_vertical_parts").select("id", { count: "exact", head: true })
      .eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("active", true),
  ]);
  for (const { count, error } of [verticals, parts]) {
    if (error || count === null) throw mapSupabaseError(error ?? { code: "UNKNOWN", message: "count missing" }, READ_FAILED);
  }
  return { verticals: verticals.count ?? 0, parts: parts.count ?? 0 };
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

// ── The poste's vertical part (lot 2c) ──────────────────────────────────────────────────────────────────────────────

const SAY = RUBRIC_POSTE_SENTENCES.refusals;
const refused = (status: 403 | 404 | 409 | 422, code: TakeoffErrorCode, message: string): never => {
  throw new TakeoffError({ status, code, retryable: false, message });
};
/** A stale write says what moved: the rubric (its lines, generations or gaine), or the poste (its part, list or unit). */
const stale = () => refused(409, TakeoffErrorCode.CONFLICT, SAY.stale);
const posteChanged = () => refused(409, TakeoffErrorCode.CONFLICT, SAY.posteChanged);

const verticalPartCommandSchema = z.discriminatedUnion("gesture", [
  z.strictObject({
    gesture: z.literal("set"),
    projectId: z.uuid(),
    itemId: z.uuid(),
    intentKey: z.uuid(),
    /** The part's revision the member saw (0: none ever set). */
    expectedRevision: z.int().min(0).max(2_147_483_647),
    scope: z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("affaire") }),
      z.strictObject({ kind: z.literal("shaft"), id: z.uuid() }), z.strictObject({ kind: z.literal("unshafted") })]),
    /** The lines ticked, by their keys: every one must still be in the rubric. */
    keys: z.array(z.string().min(1).max(400)).min(1).max(1200),
    /** What the dialog showed: the server's figure must be this one. */
    shown: z.strictObject({ quantity: z.number().positive(), unit: z.string().min(1).max(16), leftOut: z.int().min(0),
      registerRevision: z.int().min(0), stackRevision: z.int().min(0) }),
  }),
  z.strictObject({ gesture: z.literal("withdraw"), projectId: z.uuid(), itemId: z.uuid(), intentKey: z.uuid(),
    expectedRevision: z.int().min(1).max(2_147_483_647) }),
]);
export type PosteVerticalPartCommand = z.infer<typeof verticalPartCommandSchema>;
export type PosteVerticalPartResult = { part: ItemVerticalPart; action: "set" | "updated" | "withdrawn"; replayed: boolean };

type Context = Awaited<ReturnType<typeof getAuthenticatedContext>>;

/** The poste in the affaire's latest list revision: the revision's number and the poste's unit there. */
async function readPosteUnit(context: Context, projectId: string, itemId: string) {
  const { data: latest, error } = await context.supabase.from("takeoff_list_revisions").select("id, revision")
    .eq("tenant_id", context.tenantId).eq("project_id", projectId).order("revision", { ascending: false }).limit(1).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILED);
  if (!latest) return refused(404, TakeoffErrorCode.NOT_FOUND, SAY.notFound);
  const { data: entry, error: entryError } = await context.supabase.from("takeoff_list_revision_entries").select("expected_unit")
    .eq("revision_id", latest.id).eq("tenant_id", context.tenantId).eq("project_id", projectId).eq("item_id", itemId).maybeSingle();
  if (entryError) throw mapSupabaseError(entryError, READ_FAILED);
  if (!entry) return refused(404, TakeoffErrorCode.NOT_FOUND, SAY.notFound);
  return { listRevision: latest.revision, unit: (entry.expected_unit ?? "").trim() };
}

/** The receipt of a command already written under this intention, read under the member's session; null without one. */
async function readReceipt(context: Context, projectId: string, intentKey: string) {
  const { data, error } = await context.supabase.from("takeoff_item_vertical_part_events")
    .select("item_id, action, actor_id, revision, after").eq("tenant_id", context.tenantId).eq("project_id", projectId)
    .eq("intent_key", intentKey).maybeSingle();
  if (error) throw mapSupabaseError(error, READ_FAILED);
  return data;
}

/** Whether a receipt answers this very command: the same member, poste, gesture and content. */
function sameCommand(receipt: NonNullable<Awaited<ReturnType<typeof readReceipt>>>, part: ItemVerticalPart, command: PosteVerticalPartCommand,
  actor: string) {
  if (receipt.actor_id !== actor || receipt.item_id.toLowerCase() !== command.itemId.toLowerCase()) return false;
  if (command.gesture === "withdraw") return receipt.action === "withdrawn" && receipt.revision === command.expectedRevision + 1;
  const scope = command.scope.kind === "affaire" ? part.scope.kind === "all" : command.scope.kind === "unshafted"
    ? part.scope.kind === "outside" : part.scope.kind === "shaft" && part.scope.id.toLowerCase() === command.scope.id.toLowerCase();
  return receipt.action !== "withdrawn" && receipt.revision === command.expectedRevision + 1 && scope
    && JSON.stringify([...verticalPartKeys(part)].sort()) === JSON.stringify([...command.keys].sort())
    && part.quantity === command.shown.quantity && part.unit === command.shown.unit.trim() && part.leftOut === command.shown.leftOut
    && part.registerRevision === command.shown.registerRevision && part.stackRevision === command.shown.stackRevision;
}

/**
 * The part a « set » writes, computed here from the rubric read under the member's session: every key received found in
 * the scope (never a part of the selection silently), the figure in the poste's unit of the latest list, and the same
 * figure, unit, tronçons left out and generations as the dialog showed; otherwise « La rubrique a changé ».
 */
async function computePart(context: Context, command: Extract<PosteVerticalPartCommand, { gesture: "set" }>) {
  const [register, poste] = await Promise.all([loadTakeoffVerticalRegister({ projectId: command.projectId }),
    readPosteUnit(context, command.projectId, command.itemId)]);
  const measure = posteVerticalMeasure(poste.unit);
  if (!measure) return refused(422, TakeoffErrorCode.VALIDATION_ERROR, SAY.unit);
  const scope: RubricScope = command.scope.kind === "shaft" ? { kind: "shaft", number: 0, id: command.scope.id.toLowerCase() } : command.scope;
  const view = rubricView(register, scope);
  if (view.lines === null) return stale();
  const present = new Set(view.lines.map((line) => line.key));
  if (new Set(command.keys).size !== command.keys.length || command.keys.some((key) => !present.has(key))) return stale();
  const facts = verticalPartFacts(view, rubricSelection(view.lines, command.keys, measure), measure, poste.unit);
  if (!facts) return stale();
  const { shown } = command;
  // The figure shown in another unit than the poste's now: the poste changed (a new list), not the rubric.
  if (facts.unit !== shown.unit.trim()) return posteChanged();
  if (facts.quantity !== shown.quantity || facts.leftOut !== shown.leftOut
    || facts.registerRevision !== shown.registerRevision || facts.stackRevision !== shown.stackRevision) return stale();
  return { facts, listRevision: poste.listRevision };
}

function partJson(facts: VerticalPartFacts, listRevision: number) {
  const shaft = facts.scope.kind === "shaft" ? facts.scope : null;
  return {
    measure: facts.measure, quantity: facts.quantity, unit: facts.unit,
    scope_kind: facts.scope.kind, shaft_id: shaft?.id ?? null, shaft_number: shaft?.number ?? null, shaft_label: shaft?.label ?? null,
    lines: facts.lines.map((line) => ({ nature: line.nature, material_key: line.materialKey, diameter_key: line.diameterKey,
      material: line.material, diameter: line.diameter })),
    verticals_count: facts.verticals, left_out_count: facts.leftOut, register_revision: facts.registerRevision,
    stack_revision: facts.stackRevision, list_revision: listRevision,
  };
}

/**
 * The writer's refusals, by their code: a fixed French answer, never the database's text. A stale refusal names in its
 * detail what moved under the writer's locks: « poste » (the part's revision, the list revision or the poste's unit),
 * else the rubric.
 */
function writeRefused(error: { message?: string; details?: string | null }): never {
  const message = error.message ?? "";
  if (message.includes("TAKEOFF_VERTICAL_PART_STALE")) return error.details === "poste" ? posteChanged() : stale();
  if (message.includes("TAKEOFF_VERTICAL_PART_WHOLE_ENTRY")) return refused(409, TakeoffErrorCode.CONFLICT, SAY.wholeEntry);
  if (message.includes("TAKEOFF_VERTICAL_PART_NOT_FOUND")) return refused(404, TakeoffErrorCode.NOT_FOUND, SAY.notFound);
  if (message.includes("TAKEOFF_VERTICAL_PART_FORBIDDEN")) return refused(403, TakeoffErrorCode.FORBIDDEN, SAY.forbidden);
  if (message.includes("TAKEOFF_VERTICAL_PART_INTENT_CONFLICT")) return refused(409, TakeoffErrorCode.CONFLICT, SAY.conflict);
  if (message.includes("TAKEOFF_VERTICAL_PART_INVALID")) return refused(422, TakeoffErrorCode.VALIDATION_ERROR, SAY.invalid);
  throw mapSupabaseError({ code: "UNKNOWN", ...error, message }, "Impossible d’enregistrer les liaisons verticales du poste.");
}

/**
 * Sets, changes or withdraws the poste's vertical part, for the member of the session in its active company. The same
 * intention answers its first result, even once the rubric changed (its receipt is read before anything is computed);
 * the same intention with another content is a conflict.
 */
export async function writePosteVerticalPart(input: unknown): Promise<PosteVerticalPartResult> {
  const parsed = verticalPartCommandSchema.safeParse(input);
  if (!parsed.success) return refused(422, TakeoffErrorCode.VALIDATION_ERROR, SAY.invalid);
  const command = { ...parsed.data, projectId: parsed.data.projectId.toLowerCase(), itemId: parsed.data.itemId.toLowerCase(),
    intentKey: parsed.data.intentKey.toLowerCase() };
  const context = await getAuthenticatedContext();
  await assertPreparationProjectAccess(context, command.projectId);
  const receipt = await readReceipt(context, command.projectId, command.intentKey);
  if (receipt) {
    const part = parseItemVerticalPart(receipt.after);
    if (!sameCommand(receipt, part, command, context.userId)) return refused(409, TakeoffErrorCode.CONFLICT, SAY.conflict);
    return { part, action: receipt.action as PosteVerticalPartResult["action"], replayed: true };
  }
  const base = { intent_key: command.intentKey, item_id: command.itemId, gesture: command.gesture, expected_revision: command.expectedRevision };
  const written = command.gesture === "set" ? await (async () => {
    const { facts, listRevision } = await computePart(context, command);
    return { ...base, part: partJson(facts, listRevision) };
  })() : base;
  const { data, error } = await createServiceRoleClient().rpc("set_takeoff_item_vertical_part", {
    p_tenant_id: context.tenantId, p_project_id: command.projectId, p_actor: context.userId, p_command: written as unknown as Json,
  });
  if (error) writeRefused(error);
  const answer = data as { action?: unknown; replayed?: unknown } | null;
  const action = answer?.action === "set" || answer?.action === "updated" || answer?.action === "withdrawn" ? answer.action : null;
  if (!action) throw mapSupabaseError({ code: "UNKNOWN", message: "vertical part answer" }, "Impossible d’enregistrer les liaisons verticales du poste.");
  return { part: parseItemVerticalPart(data), action, replayed: answer?.replayed === true };
}
