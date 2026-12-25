import "server-only";

import type { ClaudePart } from "@/lib/ai/access/claude-api";
import { drawPictures } from "@/lib/takeoff/object-reading/pictures";
import type { VectorPageRecord } from "@/lib/takeoff/vectors/persistence";
import { CHECK_ANSWER_SCHEMA, CHECK_BRIEF } from "./check-prompt";
import { checkViews, type CheckView } from "./check-views";
import { numberDrawing, type CountedLine, type Piece } from "./pieces";
import { filledParts, labelled, pricedRequest, writtenFact, type PlannedRequest } from "./planned-request";
import { DRAWING_CHECK } from "./reader";

/**
 * The request that checks a counted drawing, planned and priced from the stored lines of a finished reading, then drawn. What
 * leaves the machine is written here: the brief, the pictures of the whole sheet, its title block included, with every counted stroke,
 * and of each number its network, which a member may have named, and its length. What a line is called never leaves. Neither the
 * plan's file, nor the affaire, nor a price is known to this module.
 */
export type CheckPlan = PlannedRequest & {
  /** The page of the plan's file, 1-based. */
  page: number;
  /** What is asked about: every one is written on a picture. */
  pieces: Piece[];
  /** How the pictures of `parts` are drawn, in their order. */
  views: CheckView[];
  /** The metres of water and gas drawn on the pictures, asked about or not. */
  counted_m: number;
};

const round = (metres: number) => Math.round(metres * 100) / 100;

/**
 * What would be asked, at what price, without drawing nor sending anything. « nothing »: no line has enough length without a size.
 * As for a card, the pictures show the whole sheet: the caller refuses a page with a contour and an affaire with masks.
 */
export function planCheck({ page, reading, lines }: { page: number; reading: Pick<VectorPageRecord, "scale" | "size_pt">; lines: readonly CountedLine[] }): CheckPlan | "nothing" {
  const { strokes, pieces: numbered } = numberDrawing(reading, lines), [width, height] = reading.size_pt;
  // A line too short to make a doubt would be paid for nothing. A legend that has one short sample in each line is not asked about either.
  const lengths = new Map<CountedLine, number>();
  for (const { line, metres } of numbered.flatMap((piece) => piece.strokes)) lengths.set(line, (lengths.get(line) ?? 0) + metres);
  const worth = numbered.filter((piece) => piece.strokes.some(({ line }) => lengths.get(line)! >= DRAWING_CHECK.minDoubt_m));
  if (!worth.length) return "nothing";
  const views = checkViews({ width, height }, strokes, worth), shown = new Set(views.flatMap(({ numbers }) => numbers)), pieces = worth.filter(({ n }) => shown.has(n));
  if (!pieces.length) return "nothing";
  const facts = pieces.map(({ n, network, metres, repeated_m }) => ({ n, reseau: network, longueur_m: round(metres), ...(round(repeated_m) > 0 && { longe_m: round(repeated_m) }),
    vues: views.flatMap(({ numbers }, index) => (numbers.includes(n) ? [index] : [])) }));
  const parts = [
    ...labelled(views.map(({ width: w, height: h, numbers }, index) => ({ width: w, height: h, label: index ? `Vue ${index} : numéros ${numbers.join(", ")}.` : "La feuille entière." }))),
    { type: "text" as const, text: `<faits>\n{"numeros":${writtenFact(facts)}}\n</faits>\n\nDonne ton avis sur ${pieces.length > 1 ? `ces ${pieces.length} numéros` : "ce numéro"}.` },
  ];
  const request = { effort: DRAWING_CHECK.effort, system: CHECK_BRIEF, schema: CHECK_ANSWER_SCHEMA, maxTokens: DRAWING_CHECK.maxTokens };
  return { ...pricedRequest(request, parts, DRAWING_CHECK.expectedOutput), page, pieces, views, counted_m: strokes.reduce((sum, { metres }) => sum + metres, 0) };
}

/** The parts of a planned request, its pictures drawn. Null, and nothing is to be sent: as for a card, one could not be drawn as the sheet shows it. */
export async function drawCheck(bytes: Uint8Array, plan: CheckPlan): Promise<ClaudePart[] | null> {
  const drawn = await drawPictures(bytes, plan.page, plan.views.map((view) => ({ picture: view, overlay: view.overlay })), []).catch(() => null);
  return !drawn || drawn.droppedImages > 0 ? null : filledParts(plan.parts, drawn.images);
}
