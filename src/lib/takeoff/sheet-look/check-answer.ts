import { z } from "zod";

import { sha256Hex } from "@/lib/takeoff/sha256";
import { PIPE_NETWORK_CODES, type PipeNetworkCode } from "@/lib/takeoff/trade-keys";
import { includedDesignation } from "@/lib/takeoff/vectors/alternatives";
import { networksJoin } from "@/lib/takeoff/vectors/legend";
import { VECTOR_GEOMETRY_LIMITS } from "@/lib/takeoff/vectors/persistence";
import { CHECK_OBJECTS, checkAnswerSchema, type CheckObject } from "./check-prompt";
import type { CheckPlan } from "./check-request-server";
import type { CountedLine, CountedStroke, Piece } from "./pieces";
import { DRAWING_CHECK } from "./reader";

/**
 * What MergeOne keeps of a checked drawing: a few questions for the member, each with the strokes to light. None changes a quantity,
 * and none says that all its strokes are to go: a hatching may hold a pipe. « autre », « je ne sais pas » and an answer less sure than
 * DRAWING_CHECK.accepted ask nothing, except where the drawing itself shows more than two pipes would count (MOST_BESIDE).
 */
const metres = z.number().nonnegative();
const doubtSchema = z.strictObject({
  /** Is it a pipe? Is it counted several times? Is it of this other network? */
  kind: z.enum(["not_pipe", "repeated", "other_network"]),
  /** What it seems to be, the longest first: only of what is no pipe. */
  seen: z.array(z.enum(CHECK_OBJECTS)).max(CHECK_OBJECTS.length).optional(),
  network: z.enum(PIPE_NETWORK_CODES).optional(),
  /** The lines of the takeoff the question is about, the longest first: several for a legend or a diagram, one otherwise. */
  lines: z.array(z.strictObject({
    id: z.string().max(400),
    /** Of the line as it was checked (linePrint): once it has another one, the question says nothing of it any more. */
    print: z.string().regex(/^[0-9a-f]{64}$/),
    /** The length in question. Of what is counted several times, what runs beside another stroke: a length to look at, more than there is to take away. */
    metres,
    /** Its strokes, by their place in the line's `segments_m`. */
    strokes: z.array(z.number().int().nonnegative()).max(VECTOR_GEOMETRY_LIMITS.segments),
  })).min(1),
});
export type DrawingDoubt = z.infer<typeof doubtSchema>;

export const checkResultSchema = z.strictObject({
  schema_version: z.literal(1),
  doubts: z.array(doubtSchema).max(DRAWING_CHECK.maxDoubts),
  /** The doubts that are not listed. */
  others: z.strictObject({ count: z.number().int(), metres }),
  /** The water and gas shown, what was asked about, and what of it nothing is known: no doubt says little when little was asked. */
  lengths: z.strictObject({ counted: metres, asked: metres, unsure: metres }),
});
export type CheckResult = z.infer<typeof checkResultSchema>;

/**
 * What a line said and drew when it was checked. Corrected or measured again, it has another print. Two things change nothing: its place
 * on its level, which the rules write in `transform` when another sheet is read, and a member who includes what a card proposed.
 */
export const linePrint = ({ item: { designation, quantity, unit }, geometry: { network, dn, scale_zone, proposed, segments_m } }: CountedLine) =>
  sha256Hex(JSON.stringify([includedDesignation(designation), quantity, unit, network, dn, scale_zone, proposed, segments_m]));

/** Past this share of the numbers left out, the answer is not one to this request. */
const MOST_MISSING = 0.2;
/** Past this share of a number beside its own other strokes, it counts more than a flow and its return: their half, and what joints add. */
const MOST_BESIDE = 0.55;
/** What stands beside the plan: one question for the sheet, whatever the lines it was counted in. */
const OFF_PLAN: ReadonlySet<CheckObject> = new Set<CheckObject>(["légende", "schéma"]);

type Said = z.infer<typeof checkAnswerSchema>["avis"][number];
/** « unnamed »: surely something else, a valve or letters. Nothing more is known of it, and nothing is asked. */
type Verdict = "pipe" | "unsure" | "unnamed" | { kind: "not_pipe"; seen: CheckObject } | { kind: "repeated" } | { kind: "other_network"; network: PipeNetworkCode };

/** A stroke that another one mostly counts already. */
const isRepeated = ({ metres: length, repeated_m }: CountedStroke) => 2 * repeated_m > length;

function verdictOf({ reponse, sur }: Said, { network, strokes }: Piece): Verdict {
  if (reponse === "je ne sais pas" || sur < DRAWING_CHECK.accepted || sur > 1) return "unsure";
  if (reponse === "autre") return "unnamed";
  if (reponse === "tuyau") return "pipe";
  // The drawing decides too: what runs beside no counted stroke is not counted twice.
  if (reponse === "compté plusieurs fois") return strokes.some(isRepeated) ? { kind: "repeated" } : "unsure";
  const seen = CHECK_OBJECTS.find((object) => object === reponse);
  if (seen) return { kind: "not_pipe", seen };
  const other = PIPE_NETWORK_CODES.find((code) => code === reponse)!;
  // HW for HW-R, EUV for EU: the same pipe, said more or less closely. EV for EU is another one.
  return networksJoin(other, network) ? "pipe" : { kind: "other_network", network: other };
}

/** The doubts of an answer, or null when the text is no answer to the request. A number that was not asked is dropped. */
export function readCheckAnswer(text: string, { pieces, counted_m }: Pick<CheckPlan, "pieces" | "counted_m">): CheckResult | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  const answer = checkAnswerSchema.safeParse(value);
  if (!answer.success) return null;
  const said = new Map<number, Said[]>();
  for (const one of answer.data.avis) for (const n of one.n) said.set(n, [...(said.get(n) ?? []), one]);
  if (pieces.filter(({ n }) => !said.has(n)).length > MOST_MISSING * pieces.length) return null;
  const verdicts = pieces.map((piece): { piece: Piece; verdict: Verdict } => {
    const [first, ...rest] = (said.get(piece.n) ?? []).map((one) => verdictOf(one, piece));
    // A number without an answer, or with two that differ, is not sure.
    const verdict = first && rest.every((other) => JSON.stringify(other) === JSON.stringify(first)) ? first : "unsure";
    // The drawing then asks by itself about what counts more than two pipes would. Only a sure answer says otherwise.
    return { piece, verdict: verdict === "unsure" && piece.within_m > MOST_BESIDE * piece.metres ? { kind: "repeated" } : verdict };
  });
  const doubts = new Map<string, { doubt: Omit<DrawingDoubt, "lines">; seen: Map<CheckObject, number>; lines: Map<string, DrawingDoubt["lines"][number]> }>();
  for (const { piece, verdict } of verdicts) {
    if (typeof verdict === "string") continue;
    const { kind } = verdict, network = kind === "other_network" ? { network: verdict.network } : {}, offPlan = kind === "not_pipe" && OFF_PLAN.has(verdict.seen);
    for (const stroke of piece.strokes) {
      if (kind === "repeated" && !isRepeated(stroke)) continue;
      const { line } = stroke, length = kind === "repeated" ? stroke.repeated_m : stroke.metres, key = JSON.stringify([kind, network, offPlan || line.id]);
      const { doubt, seen, lines } = doubts.get(key) ?? { doubt: { kind, ...network }, seen: new Map(), lines: new Map() };
      const own = lines.get(line.id) ?? { id: line.id, print: linePrint(line), metres: 0, strokes: [] };
      own.metres += length;
      own.strokes.push(stroke.index);
      if (kind === "not_pipe") seen.set(verdict.seen, (seen.get(verdict.seen) ?? 0) + length);
      doubts.set(key, { doubt, seen, lines: lines.set(line.id, own) });
    }
  }
  const sum = (of: ReadonlyArray<{ metres: number }>) => of.reduce((total, one) => total + one.metres, 0);
  const sorted = [...doubts.values()].map(({ doubt, seen, lines }): { metres: number; doubt: DrawingDoubt } => ({ metres: sum([...lines.values()]),
    doubt: { ...doubt, ...(seen.size > 0 && { seen: [...seen].sort((a, b) => b[1] - a[1]).map(([object]) => object) }),
      lines: [...lines.values()].sort((a, b) => b.metres - a.metres).map((line) => ({ ...line, strokes: line.strokes.sort((a, b) => a - b) })) } })).sort((a, b) => b.metres - a.metres);
  const listed = sorted.filter((one) => one.metres >= DRAWING_CHECK.minDoubt_m).slice(0, DRAWING_CHECK.maxDoubts), others = sorted.filter((one) => !listed.includes(one));
  return { schema_version: 1, doubts: listed.map(({ doubt }) => doubt), others: { count: others.length, metres: sum(others) },
    lengths: { counted: counted_m, asked: sum(pieces), unsure: sum(verdicts.flatMap(({ piece, verdict }) => (verdict === "unsure" || verdict === "unnamed" ? [piece] : []))) } };
}
