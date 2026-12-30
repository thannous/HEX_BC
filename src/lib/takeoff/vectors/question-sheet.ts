import { z } from "zod";

import { jsonbTextBytes } from "@/lib/takeoff/rules/jsonb-size";
import { cutToCodeUnits } from "@/lib/text-cut";
import { isAirNetwork, NETWORK_CODES, PIPE_NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { isMeasuredNetwork, isNetworkClass } from "@/lib/takeoff/vectors/classify";
import { areFrankColors, isPen } from "@/lib/takeoff/vectors/colors";
import { segmentLength, type Segment } from "@/lib/takeoff/vectors/geometry";
import { readStrokes, type PageModel } from "@/lib/takeoff/vectors/page-model";
import type { VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { penIdSchema, questionStrokesSchema, reviewAnswerSchema, STROKE_UNITS } from "@/lib/takeoff/vectors/review-questions-contracts";
import { CHOICES, conventionOf, PIPE_SIGNS, reviewPlan, type ReviewedSheet, type ReviewPlan } from "@/lib/takeoff/vectors/review-questions";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";

// What a page of a reading asks its member, as the database keeps it (takeoff_vector_pages.questions): the questions and
// what is set aside (review-questions.ts), with the strokes the screen draws back. It is written once, with the reading; a
// member's answers live in their own rows (user-correspondence.ts) and never change it.
// - `list` is what the list of questions needs, `strokes` what one sheet needs: they are read apart.
// - `counted` says which answers this very reading was measured with: the screen's « comptée », whatever was said since.
// - Strokes are bounded for a phone and for the row: the longest of each pen, with a share kept for what is set aside. A
//   pen whose drawing is not whole says so (`cut`).

/** The column's check: octet_length(questions::text). */
export const QUESTION_SHEET_MAX_BYTES = 524_288;
/** Strokes drawn back for one pen, and for all of them; what is set aside has its own, so that a question never hides it. */
export const QUESTION_STROKES = { asked: { pen: 800, sheet: 5_000 }, aside: { pen: 300, sheet: 3_000 } } as const;
/** Pens a sheet lists, the most useful first; fewer when their words alone are too heavy for the row. */
const PENS = [600, 300, 100];

/** Signs a question keeps: every kind of them, some for more than one network. */
const SIGNS = 12;

const id = penIdSchema, length = z.number().nonnegative();
const network = z.enum(PIPE_NETWORK_CODES);
export const questionPenSchema = z.strictObject({
  id, convention: z.string().max(400),
  /** The drawing's own: its colours (a layer may hold several), width, dash and layer name. */
  colors: z.array(z.string().max(16)).max(4), width: z.number(), dash: z.string().max(120).nullable(), layer: z.string().max(200).nullable(), length_pt: length,
});
export const questionProposalSchema = z.strictObject({ network: network.nullable(), evidence: z.array(z.strictObject({ kind: z.enum(PIPE_SIGNS), network: z.enum(NETWORK_CODES).nullable(), count: z.int().nonnegative() })).max(SIGNS), choices: z.array(network).max(CHOICES) });
export const questionListSchema = z.strictObject({
  pens: z.array(questionPenSchema).max(PENS[0]),
  questions: z.array(z.strictObject({
    ids: z.array(id).min(1), convention: z.string().max(400), length_pt: length, probable_pt: length, proposal: questionProposalSchema.nullable(),
    print: z.string().nullable(), shared: z.boolean(),
  })),
  aside: z.array(z.strictObject({ id, convention: z.string().max(400), reason: z.string().max(300), length_pt: length, answerable: z.boolean(),
    existing: z.array(network).max(SIGNS).optional() })),
  counted: z.record(id, reviewAnswerSchema),
  /** The networks the sheet reads by itself, and the length of their pens: the document's are offered with a question. */
  read: z.partialRecord(network, length),
  /** Pens past the limit, never lost in silence. */
  left_out: z.int().nonnegative(),
});
export const questionSheetSchema = z.strictObject({ version: z.literal(1), list: questionListSchema, strokes: questionStrokesSchema });
export type QuestionList = z.infer<typeof questionListSchema>;
export type QuestionStrokes = z.infer<typeof questionStrokesSchema>;
export type QuestionSheet = z.infer<typeof questionSheetSchema>;

const cut = (text: string, most: number) => cutToCodeUnits(text.replaceAll("\0", ""), most);
/** The colours a pen is listed with, those told apart at first sight first: cut, a layer that draws in two never looks as if it drew in one. */
function tellingColors(colors: readonly string[]) {
  const pens = colors.filter(isPen), apart = pens.reduce<string[]>((kept, color) => (kept.every((known) => areFrankColors(known, color)) ? [...kept, color] : kept), []);
  return [...new Set([...apart, ...pens, ...colors])].slice(0, 4);
}
const round = (value: number) => Math.round(value * 100) / 100;
const pipes = (networks: readonly (NetworkCode | null)[]) => networks.flatMap((one) => (one === null || isAirNetwork(one) ? [] : [one]));
const storable = (group: string) => id.safeParse(group).success && group.isWellFormed() && !group.includes("\0");

/** The answers a reading took: the network it measured a pen, or its unnamed strokes, as; or a pen it left out. */
function countedAnswers(groups: VectorPageReading["groups"], said: ReadonlyMap<string, VectorClass>): QuestionList["counted"] {
  return Object.fromEntries(groups.flatMap((group) => {
    // The answer of a whole layer is told as it was given, by the colour that took it (page-model.ts answersByGroup).
    const id = group.tint && !said.has(group.id) ? `oc:${group.layer}` : group.id, answer = reviewAnswerSchema.safeParse(said.get(id));
    if (!answer.success) return [];
    // « Pas du tuyau » said of a wall changes nothing, and holds.
    const taken = group.source === "user" ? group.class ?? group.rest : group.class === null || isNetworkClass(group.class) ? null : "autre";
    return taken === answer.data ? [[id, answer.data]] : [];
  }));
}

/** The pipe networks a page reads without its member, with the length of their pens. */
function readNetworks({ model, reading }: ReviewedSheet): QuestionList["read"] {
  const read: QuestionList["read"] = {};
  reading.groups.forEach((group, at) => {
    const { hidden, visibleLength_pt } = model.groups[at], [one] = isMeasuredNetwork(group) ? pipes([group.class]) : [];
    if (one && !hidden) read[one] = round((read[one] ?? 0) + visibleLength_pt);
  });
  return read;
}

/** Share `total` between pens that want these many: the small ones whole, the others alike. */
function shares(wanted: readonly number[], total: number) {
  const given = wanted.map(() => 0), order = wanted.map((_, pen) => pen).sort((left, right) => wanted[left] - wanted[right]);
  let left = total;
  order.forEach((pen, rank) => { left -= given[pen] = Math.min(wanted[pen], Math.floor(left / (order.length - rank))); });
  return given;
}

type Drawn = Array<readonly [pen: string, strokes: QuestionStrokes[string]]>;
/** The strokes of the pens to draw back, the longest of each, within a sheet's limits. */
function drawnStrokes(pens: ReadonlyArray<{ id: string; strokes: readonly Segment[] }>, limits: { pen: number; sheet: number }, { width, height }: { width: number; height: number }): Drawn {
  const given = shares(pens.map(({ strokes }) => Math.min(strokes.length, limits.pen)), limits.sheet);
  const unit = (value: number, along: number) => Math.min(STROKE_UNITS, Math.max(0, Math.round((value / Math.max(along, 1)) * STROKE_UNITS)));
  return pens.map(({ id: pen, strokes }, rank) => {
    const drawn = given[rank] < strokes.length ? [...strokes].sort((left, right) => segmentLength(right) - segmentLength(left)).slice(0, given[rank]) : strokes;
    return [pen, { cut: drawn.length < strokes.length, at: drawn.flatMap(({ x0, y0, x1, y1 }) => [unit(x0, width), unit(y0, height), unit(x1, width), unit(y1, height)]) }];
  });
}
const undrawn = (pens: Drawn): Drawn => pens.map(([pen, { cut: short, at }]) => [pen, { cut: short || at.length > 0, at: [] }]);

/** The strokes as printed of the pens that draw no straight run: dots, small symbols, bends. */
function printedStrokes(model: PageModel, wanted: ReadonlySet<string>) {
  const found = new Map<string, Segment[]>([...wanted].map((pen) => [pen, []])), strokeAt = readStrokes(model);
  if (wanted.size > 0) model.segmentGroup.forEach((group, at) => { if (!model.segmentNearWhite[at]) found.get(model.groups[group].id)?.push(strokeAt(at)); });
  return found;
}

/**
 * What a read page asks: from the page as if nobody had answered (pipeline.ts `withoutMember`), the groups as finally
 * read, and the answers they were read with. Null when even a short list does not fit the row.
 */
export function readQuestions(review: ReviewedSheet, groups: VectorPageReading["groups"], said: ReadonlyMap<string, VectorClass> = new Map()): QuestionSheet | null {
  const plan = reviewPlan(review), read = readNetworks(review);
  for (const most of PENS) {
    const sheet = sheetWithin(review.model, plan, read, groups, said, most);
    if (sheet) return sheet;
  }
  return null;
}

/** The sheet with this many pens at most, or null when their words do not fit the row. */
function sheetWithin(model: PageModel, { questions, aside, strokes: runs }: ReviewPlan, read: QuestionList["read"], groups: VectorPageReading["groups"], said: ReadonlyMap<string, VectorClass>, most: number) {
  // The questions first, then what a member answered elsewhere (« Couleur du réseau »), then what is set aside.
  const ranked = [...new Set([...questions.flatMap(({ ids }) => ids), ...groups.flatMap((group) => (said.has(group.id) ? [group.id] : [])), ...aside.map((pen) => pen.id)])];
  const kept = new Set(ranked.filter(storable).slice(0, most)), byId = new Map(model.groups.map((group) => [group.id, group]));
  const list: QuestionList = {
    pens: [...kept].map((pen) => {
      const group = byId.get(pen)!, { colors, width, dash, layerName } = group;
      return { id: pen, convention: cut(conventionOf(group), 400), colors: tellingColors(colors).map((color) => cut(color, 16)), width: round(width),
        dash: dash === null ? null : cut(dash, 120), layer: layerName === null ? null : cut(layerName, 200), length_pt: round(group.visibleLength_pt) };
    }),
    questions: questions.flatMap((question) => {
      const { proposal } = question, ids = question.ids.filter((pen) => kept.has(pen));
      return ids.length === 0 ? [] : [{ ...question, ids, convention: cut(question.convention, 400), length_pt: round(question.length_pt), probable_pt: round(question.probable_pt),
        proposal: proposal && { network: pipes([proposal.network])[0] ?? null, evidence: proposal.evidence.slice(0, SIGNS), choices: pipes(proposal.choices) } }];
    }),
    aside: aside.flatMap((pen) => (kept.has(pen.id) ? [{ ...pen, convention: cut(pen.convention, 400), reason: cut(pen.reason, 300), length_pt: round(pen.length_pt),
      ...(pen.existing && { existing: pen.existing.slice(0, SIGNS) }) }] : [])),
    counted: Object.fromEntries(Object.entries(countedAnswers(groups, said)).filter(([pen]) => kept.has(pen) || !byId.has(pen))),
    read,
    left_out: ranked.length - kept.size,
  };
  const printed = printedStrokes(model, new Set([...kept].filter((pen) => !runs.get(pen)?.length))), setAside = new Set(list.aside.map((pen) => pen.id));
  const drawn = (among: boolean, limits: { pen: number; sheet: number }) => drawnStrokes([...kept].filter((pen) => setAside.has(pen) === among)
    .map((pen) => ({ id: pen, strokes: printed.get(pen) ?? runs.get(pen)! })), limits, model.extraction);
  const asked = drawn(false, QUESTION_STROKES.asked), others = drawn(true, QUESTION_STROKES.aside);
  // A row too heavy keeps its words before its drawing, and the questions' drawing before the rest's.
  for (const strokes of [[...asked, ...others], [...asked, ...undrawn(others)], [...undrawn(asked), ...undrawn(others)]]) {
    const sheet: QuestionSheet = { version: 1, list, strokes: Object.fromEntries(strokes) };
    if (jsonbTextBytes(sheet) <= QUESTION_SHEET_MAX_BYTES) return sheet;
  }
  return null;
}
