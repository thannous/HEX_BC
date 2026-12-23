import { z } from "zod";

import type { NormalBox } from "./grid";
import type { TileReply } from "./reader";

/**
 * A zone's answer: its schema, and whether it can be trusted as a reading. A zone is read only when the code printed in
 * its margin came back, the answer is whole, its points lie in the picture and no kind announces more objects than it
 * has points. Anything else is « Non lue », never zero. A kind may announce fewer objects than it has points: the
 * less sure ones beyond that number are doubts, whatever their confidence says.
 */

const MAX_OBJECTS = 300;

export function tileAnswerSchema(kinds: readonly string[]) {
  return z.strictObject({
    code: z.string(),
    objets: z.array(z.strictObject({ sorte: z.enum(kinds), x: z.number(), y: z.number(), confiance: z.number().min(0).max(1) })).max(MAX_OBJECTS),
    nombres: z.strictObject(Object.fromEntries(kinds.map((kind) => [kind, z.number().int().min(0)]))),
  });
}
export type TileAnswer = z.infer<ReturnType<typeof tileAnswerSchema>>;

/** `x`, `y` in the pixels of the zone's picture. `rank`: its place in the answer. `uncounted`: placed, and left out of the number announced. */
export type TilePoint = { kind: string; x: number; y: number; confidence: number; rank: number; uncounted?: true };
/** Why a zone is not read. The runner adds its own: the picture lacks an image, the provider refuses it, the reading was stopped. */
export type UnreadReason = "truncated" | "invalid" | "contradiction" | "code" | "lost" | "image_missing" | "refused" | "stopped";
export type TileOutcome = { state: "read"; points: TilePoint[] } | { state: "unread"; reason: UnreadReason };

const unread = (reason: UnreadReason): TileOutcome => ({ state: "unread", reason });

export function readTileAnswer(reply: Pick<TileReply, "text" | "complete">, expected: { code: string; kinds: readonly string[]; width: number; height: number }): TileOutcome {
  if (reply.text === null) return unread("lost");
  if (!reply.complete) return unread("truncated");
  let value: unknown;
  try {
    value = JSON.parse(reply.text);
  } catch {
    return unread("invalid");
  }
  const parsed = tileAnswerSchema(expected.kinds).safeParse(value);
  if (!parsed.success) return unread("invalid");
  const { code, objets, nombres } = parsed.data;
  if (code.trim().toUpperCase() !== expected.code) return unread("code");
  if (objets.some(({ x, y }) => x < 0 || y < 0 || x > expected.width || y > expected.height)) return unread("invalid");
  const placed = new Map<string, number>();
  for (const { sorte } of objets) placed.set(sorte, (placed.get(sorte) ?? 0) + 1);
  if (expected.kinds.some((kind) => nombres[kind] > (placed.get(kind) ?? 0))) return unread("contradiction");
  const points = objets.map(({ sorte, x, y, confiance }, rank): TilePoint => ({ kind: sorte, x, y, confidence: confiance, rank }));
  for (const kind of placed.keys()) {
    for (const point of points.filter((other) => other.kind === kind).sort((a, b) => b.confidence - a.confidence).slice(nombres[kind])) point.uncounted = true;
  }
  return { state: "read", points };
}

/**
 * No zone that was read saw anything: the page is to be read again, whatever each zone says. An empty answer is what a
 * model gives when it did not look, and some answers cut or lost beside the empty ones make their zero no truer.
 */
export function readsNothing(outcomes: readonly TileOutcome[]) {
  const read = outcomes.filter((outcome) => outcome.state === "read");
  return read.length > 0 && read.every((outcome) => outcome.points.length === 0);
}

/** A zone as the merge takes it: where it lies on the page, where its frame lies in its picture, what was read. */
export type TileReading = { tile: number; frame: NormalBox; denominator: number; framePx: NormalBox; points: readonly TilePoint[] };
