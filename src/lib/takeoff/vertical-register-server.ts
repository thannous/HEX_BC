import "server-only";

import { z } from "zod";

import { getAuthenticatedContext } from "@/lib/auth/tenant-context";
import { mapSupabaseError } from "@/lib/http/api-response";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import { assertPreparationProjectAccess } from "@/lib/takeoff/preparation-repository";
import { VERTICAL_LIMITS, VERTICAL_TEXT_MAX, type StoredVerticalRegister } from "@/lib/takeoff/vertical-register";
import type { Json } from "@/types/database";

/**
 * « Liaisons verticales » of the affaire (lot 2a of the vertical links): its gaines, its verticals and their tronçons,
 * declared by hand. The member's session reads them with the levels of the cadrage's stack
 * (read_takeoff_vertical_register, under RLS) and saves the whole rubric (save_takeoff_vertical_register), which checks
 * the right, the affaire, both revisions and every reference itself. Nothing here writes a poste, a devis or the stack.
 */

const projectIdSchema = z.uuid();

/** The stored rubric (revision 0 and nothing before its first save), its stack's levels, and whether the member may save. */
export async function loadTakeoffVerticalRegister(input: { projectId: string }): Promise<StoredVerticalRegister & { can_write: boolean }> {
  const projectId = projectIdSchema.parse(input.projectId);
  const context = await getAuthenticatedContext();
  await assertPreparationProjectAccess(context, projectId);
  // One statement: the rubric and the levels it names come from the same snapshot.
  const { data, error } = await context.supabase.rpc("read_takeoff_vertical_register", { p_project_id: projectId });
  if (error || !data) throw mapSupabaseError(error ?? { code: "UNKNOWN", message: "register missing" }, "Impossible de charger les liaisons verticales.");
  const canWrite = await assertPreparationProjectAccess(context, projectId, true).then(() => true, () => false);
  return { ...(data as unknown as StoredVerticalRegister), can_write: canWrite };
}

/** A text as the writer keeps it: trimmed, no control character, within its bound. */
const text = (max: number) => z.string().min(1).max(max).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const metres = z.number().multipleOf(0.01).max(VERTICAL_LIMITS.metres);
const runSchema = z.strictObject({
  id: z.uuid().nullable(),
  bottom_level_id: z.uuid().nullable(),
  bottom_removed: z.literal(true).optional(),
  top_level_id: z.uuid().nullable(),
  top_removed: z.literal(true).optional(),
  crosses_top_slab: z.boolean(),
  typed_height_m: metres.positive().nullable(),
  extra_length_m: metres.min(0),
  extra_note: text(VERTICAL_TEXT_MAX.extraNote).nullable(),
  material: text(VERTICAL_TEXT_MAX.material).nullable(),
  diameter: text(VERTICAL_TEXT_MAX.diameter).nullable(),
});
const verticalSchema = z.strictObject({
  id: z.uuid().nullable(),
  nature: z.string().regex(/^[A-Z][A-Z0-9]{0,7}$/),
  number: z.string().regex(/^[A-Z0-9]{1,6}$/),
  shaft: z.int().min(1).max(VERTICAL_LIMITS.shaftNumber).nullable(),
  note: text(VERTICAL_TEXT_MAX.note).nullable(),
  runs: z.array(runSchema).max(VERTICAL_LIMITS.runsPerVertical),
});
const shaftSchema = z.strictObject({
  id: z.uuid().nullable(),
  number: z.int().min(1).max(VERTICAL_LIMITS.shaftNumber),
  label: text(VERTICAL_TEXT_MAX.shaftLabel).nullable(),
});
const saveSchema = z.strictObject({
  projectId: z.uuid(),
  expectedRevision: z.int().min(0),
  expectedStackRevision: z.int().min(0),
  shafts: z.array(shaftSchema).max(VERTICAL_LIMITS.shafts),
  verticals: z.array(verticalSchema).max(VERTICAL_LIMITS.verticals)
    .refine((verticals) => verticals.reduce((count, vertical) => count + vertical.runs.length, 0) <= VERTICAL_LIMITS.runs),
});

const INVALID_MESSAGE = "Ces liaisons verticales ne peuvent pas être enregistrées : vérifiez les noms, les gaines, les niveaux et les longueurs.";

function saveRefused(error: { message?: string }): never {
  const message = error.message ?? "";
  if (message.includes("TAKEOFF_VERTICAL_REGISTER_CONFLICT")) {
    throw new TakeoffError({ status: 409, code: TakeoffErrorCode.CONFLICT, retryable: false,
      message: "Les liaisons verticales ou les niveaux du bâtiment ont été modifiés entre-temps, dans un autre onglet ou par un autre membre. Vos modifications restent affichées : rechargez la rubrique enregistrée pour les comparer." });
  }
  if (message.includes("TAKEOFF_VERTICAL_REGISTER_FORBIDDEN")) {
    throw new TakeoffError({ status: 403, code: TakeoffErrorCode.FORBIDDEN, retryable: false,
      message: "Seuls les chiffreurs de l’affaire enregistrent ses liaisons verticales." });
  }
  if (message.includes("TAKEOFF_VERTICAL_REGISTER_NOT_FOUND")) {
    throw new TakeoffError({ status: 404, code: TakeoffErrorCode.NOT_FOUND, retryable: false, message: "Affaire introuvable." });
  }
  if (message.includes("TAKEOFF_VERTICAL_REGISTER_INVALID")) {
    throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false, message: INVALID_MESSAGE });
  }
  throw mapSupabaseError({ code: "UNKNOWN", ...error, message }, "Impossible d’enregistrer les liaisons verticales.");
}

/** Saves the whole rubric under the member's session; the answer is the rubric as stored, read in the same transaction. */
export async function saveTakeoffVerticalRegister(input: unknown): Promise<StoredVerticalRegister> {
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) throw new TakeoffError({ status: 422, code: TakeoffErrorCode.VALIDATION_ERROR, retryable: false, message: INVALID_MESSAGE });
  const context = await getAuthenticatedContext();
  await assertPreparationProjectAccess(context, parsed.data.projectId, true);
  const { data, error } = await context.supabase.rpc("save_takeoff_vertical_register", {
    p_project_id: parsed.data.projectId, p_expected_revision: parsed.data.expectedRevision,
    p_expected_stack_revision: parsed.data.expectedStackRevision,
    p_shafts: parsed.data.shafts as unknown as Json, p_verticals: parsed.data.verticals as unknown as Json,
  });
  if (error) saveRefused(error);
  return data as unknown as StoredVerticalRegister;
}
