import { z } from "zod";

import { PIPE_NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";

// « Cette couleur est l’EF » (user-correspondence.ts): the commands of a page's correspondences
// (POST /api/takeoff/jobs/{jobId}/vector-pages/{pageId}/correspondences) and what they answer. The screen sends a tap
// in [0, 1] of the visible page (as the hand measures do), never a length: the server reads the page again and says it.

const unit = z.number().finite().min(0).max(1);
// A pipe's network only, as the table's check says: an air duct's colour is no member's to say yet (air ducts, lot 1).
const network = z.enum(PIPE_NETWORK_CODES);
const groupId = z.string().min(3).max(300).regex(/^(oc|c):/);

export const userCorrespondenceCommandSchema = z.discriminatedUnion("action", [
  // What saying it would give: the pen under the tap (point and the tap's tolerance in page points), or a kept pen again.
  z.strictObject({
    action: z.literal("preview"), network,
    point: z.strictObject({ x: unit, y: unit }).optional(),
    tolerance_pt: z.number().finite().min(0.5).max(24).optional(),
    group_id: groupId.optional(),
  }),
  // Keeps it, once the server reads the same length as the one the member saw. `dismissed`: the preview told them that a
  // member said this pen is no pipe, a word this one replaces.
  z.strictObject({ action: z.literal("save"), network, group_id: groupId, expected_length_m: z.number().finite().nonnegative().max(1_000_000),
    dismissed: z.literal(true).optional() }),
  z.strictObject({ action: z.literal("remove"), id: z.uuid() }),
]);
export type UserCorrespondenceCommand = z.infer<typeof userCorrespondenceCommandSchema>;

/** What a preview says the pen was read as when a member said « Ne pas compter » of it. */
export const DISMISSED_PEN = "pas du tuyau";

const finite = z.number().finite();
export const userCorrespondencePenSchema = z.strictObject({
  group_id: z.string(), colors: z.array(z.string()), width: finite, dash: z.string().nullable(), layer_name: z.string().nullable(),
});
export type UserCorrespondencePenView = z.infer<typeof userCorrespondencePenSchema>;

export const userCorrespondenceRowSchema = z.strictObject({
  id: z.uuid(), group_id: z.string(), network, created_at: z.string(),
  /** Said by the member reading, or by another member of the company: who, by name, is not shown. */
  mine: z.boolean(),
});
export type UserCorrespondenceRow = z.infer<typeof userCorrespondenceRowSchema>;

export const userCorrespondencePreviewSchema = z.strictObject({
  action: z.literal("preview"),
  pen: userCorrespondencePenSchema,
  network,
  previous: z.string().nullable(),
  /** The network's length on the page with the correspondence, and the part this pen adds, in metres to the centimetre. */
  length_m: finite,
  added_m: finite,
  /** The network's length that waits for a person, in the grey of the background or held for another reason, which the length leaves out; absent when there is none. */
  background_m: finite.optional(),
  scale_denominator: finite,
  segments: z.array(z.tuple([finite, finite, finite, finite])),
  segments_cut: z.boolean(),
  /** The visible page the segments are a share of, in points (width, height): a shared band's share is measured on it. */
  page_size_pt: z.tuple([finite, finite]),
  /** The pen's row when it is already kept for this network. */
  kept: userCorrespondenceRowSchema.nullable(),
});
export type UserCorrespondencePreviewView = z.infer<typeof userCorrespondencePreviewSchema>;

export const userCorrespondenceRefusalSchema = z.strictObject({ action: z.literal("refused"), message: z.string() });

export const userCorrespondenceSavedSchema = z.strictObject({
  action: z.literal("saved"), correspondence: userCorrespondenceRowSchema, length_m: finite,
});
export const userCorrespondenceRemovedSchema = z.strictObject({ action: z.literal("removed"), id: z.uuid() });

export const userCorrespondenceAnswerSchema = z.discriminatedUnion("action", [
  userCorrespondencePreviewSchema, userCorrespondenceRefusalSchema, userCorrespondenceSavedSchema, userCorrespondenceRemovedSchema,
]);
export type UserCorrespondenceAnswer = z.infer<typeof userCorrespondenceAnswerSchema>;

export const userCorrespondenceListSchema = z.strictObject({ correspondences: z.array(userCorrespondenceRowSchema) });

/** The entry's note is stored up to this many characters (quantity-entry.ts QUANTITY_ENTRY_NOTE_MAX). */
const NOTE_MAX = 500;

/**
 * The note the entry starts with: who said what (a member, never a name), on which page and pen, and what the reading
 * measured with it. The member may change it before confirming.
 */
export function userCorrespondenceNote(input: { network: NetworkCode; page: number; colors: readonly string[]; length: string;
  scaleDenominator: number }) {
  const pen = input.colors.length ? `trait ${input.colors.slice(0, 3).join(", ")}` : "trait du plan";
  const note = `Couleur associée au réseau ${input.network} par un membre (${pen}, page ${input.page}) : `
    + `la lecture vectorielle relue avec cette association mesure ${input.length} sur la page, échelle 1/${Math.round(input.scaleDenominator)}.`;
  return note.length <= NOTE_MAX ? note : `Couleur associée au réseau ${input.network} par un membre, page ${input.page} : ${input.length}.`;
}
