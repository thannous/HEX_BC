import { z } from "zod";

import { PIPE_NETWORK_CODES } from "@/lib/takeoff/trade-keys";

// « Qu'est-ce que ces traits ? » (review-questions.ts): what the screen reads of a job's questions, the strokes of a sheet,
// and the answer it sends (/api/takeoff/jobs/{jobId}/questions). Nothing here says which network is the likeliest: three are
// offered, always in the order of the trade, and the member chooses.

/** As the database holds them (answer_takeoff_vector_question): sheets and pens an answer names. What a sheet keeps:
 * USER_CORRESPONDENCE_LIMITS (user-correspondence.ts). */
export const QUESTION_ANSWER_LIMITS = { sheets: 200, pens: 2_000 } as const;
/** Pens set aside a job lists, the longest first: enough for the largest sets of plans, within what a response may weigh. */
export const ASIDE_PENS = 10_000;
/** Strokes run along the visible page, across then down, from 0 to this. */
export const STROKE_UNITS = 100_000;

const network = z.enum(PIPE_NETWORK_CODES);
/** A pipe's network, or « Ne pas compter » (« autre »). */
export const reviewAnswerSchema = z.enum([...PIPE_NETWORK_CODES, "autre"]);
export const penIdSchema = z.string().min(3).max(300).regex(/^(oc|c):/);
/** Straight strokes, four numbers each: x0, y0, x1, y1. `cut`: the sheet draws more of this pen than is kept. */
export const questionStrokesSchema = z.record(penIdSchema, z.strictObject({ cut: z.boolean(), at: z.array(z.int().min(0).max(STROKE_UNITS)) }));

/** A sheet of the reading, and its pens an answer is for. */
const targetsSchema = z.array(z.strictObject({ page: z.uuid(), groups: z.array(penIdSchema).min(1) })).min(1);
/** The networks offered before the whole list (offeredNetworks). */
const choices = z.array(network).length(3);
/** The network the plan names of strokes it says, or may say, that nobody has to lay: the one to count them in. */
const named = network.optional();
/** What the office draws the same way on these sheets: one answer is for all of them. */
const drawn = {
  /** Stable while the first pen of its first sheet stays in it. */
  id: z.string(),
  /** How it is drawn, on its first sheet: colours « #rrggbb » (or « pattern »), width in points, dash « 6,3@0 » (lengths, then
   * phase); the layer’s name when the drawing has one. */
  pen: z.strictObject({ colors: z.array(z.string()), width: z.number(), dash: z.string().nullable(), layer: z.string().nullable() }),
  targets: targetsSchema,
};
export const reviewQuestionsSchema = z.strictObject({
  /** The member may answer: the job is finished, on a plan set, and theirs to change. */
  can_answer: z.boolean(),
  /** The job's sheets, `sorted` once their questions are known: a sheet read before, or not a drawing, is not. */
  sheets: z.array(z.strictObject({ id: z.uuid(), file: z.string().nullable(), page: z.int().positive(), sorted: z.boolean() })),
  /** The most useful first. `evidence`: what the plan says of these strokes, in a few sentences, each with the sheets it is read
   * on. `shared`: the strokes a label names keep its network, whatever the answer. */
  questions: z.array(z.strictObject({ ...drawn, evidence: z.array(z.strictObject({ text: z.string(), pages: z.array(z.uuid()).min(1) })), choices, named, shared: z.boolean() })),
  /** The last one first. `counted`: this reading was measured with it on all its sheets; else the next one will be. */
  answered: z.array(z.strictObject({ ...drawn, answer: reviewAnswerSchema, counted: z.boolean() })),
  /** The longest first. Not `answerable`: labels already say its strokes, one by one. `existing`: the plan says nobody has to lay
   * them, there already or another's work. */
  aside: z.array(z.strictObject({ ...drawn, reason: z.string(), answerable: z.boolean(), choices, named, existing: z.literal(true).optional() })),
  /** Pens past what a sheet or a job lists, in none of the above. */
  left_out: z.int().nonnegative(),
  /** Conventions answered, changed or taken back since this reading: only the next one will measure with them. */
  waiting: z.int().nonnegative(),
});
export type ReviewQuestionsView = z.infer<typeof reviewQuestionsSchema>;

export const questionPageStrokesSchema = z.strictObject({ strokes: questionStrokesSchema });
export type QuestionPageStrokes = z.infer<typeof questionPageStrokesSchema>;

export const reviewAnswerCommandSchema = z.strictObject({
  /** Null: the question is open again. */
  answer: reviewAnswerSchema.nullable(),
  /** The answer the member saw on these sheets, null for none: another member's word since is never written over. */
  seen: reviewAnswerSchema.nullable(),
  targets: targetsSchema.max(QUESTION_ANSWER_LIMITS.sheets)
    .refine((targets) => targets.reduce((sum, { groups }) => sum + groups.length, 0) <= QUESTION_ANSWER_LIMITS.pens),
});
export type ReviewAnswerCommand = z.infer<typeof reviewAnswerCommandSchema>;
