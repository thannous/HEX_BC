import { z } from "zod";

import { readsNothing, readTileAnswer, type TileOutcome, type TileReading, type UnreadReason } from "@/lib/takeoff/object-reading/answer";
import type { NormalBox, PageSize } from "@/lib/takeoff/object-reading/grid";
import { mergeTiles } from "@/lib/takeoff/object-reading/merge";

// The reading of one sheet as a file: the zones asked, and the answer of each once it came. `--prepare` writes it with
// no answer, whoever sends the requests fills `reply` in, `--answers` scores it. It needs nothing else: neither the PDF
// nor the pictures. It holds real positions: it stays out of the repository.

const NormalBoxSchema = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const SizeSchema = { width: z.number().positive(), height: z.number().positive() };

export const ObjectReadingFileSchema = z.strictObject({
  schema_version: z.literal(1),
  document: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  page: z.number().int().min(1),
  /** The displayed page, in points. */
  page_size: z.strictObject(SizeSchema),
  reader: z.strictObject({ provider: z.string(), model: z.string(), effort: z.string().nullable(), prompt_version: z.string() }),
  /** The kinds asked: an answer names no other. */
  kinds: z.array(z.string()).min(1),
  tiles: z.array(z.strictObject({
    tile: z.number().int().min(0),
    /** On the displayed page, 0..1. */
    frame: NormalBoxSchema,
    denominator: z.number().positive(),
    /** The picture sent, and its frame in its own pixels. */
    picture: z.strictObject({ ...SizeSchema, frame: NormalBoxSchema }),
    code: z.string(),
    /** `waiting`: sent, or to send. The others are never sent: nothing drawn, masked, or the page lacks an embedded image. */
    state: z.enum(["waiting", "blank", "masked", "image_missing"]),
    /** The model's text as received, null when it was lost. Absent: not sent yet. `complete`: false when it was cut. */
    reply: z.strictObject({ text: z.string().nullable(), complete: z.boolean(), cost_nano_usd: z.number().nonnegative().nullable() }).optional(),
  })).min(1),
});
export type ObjectReadingFile = z.infer<typeof ObjectReadingFileSchema>;
type FileTile = ObjectReadingFile["tiles"][number];

export type ReadZones = { total: number; blank: number; masked: number; read: number; unread: Array<{ tile: number; reason: UnreadReason }> };

function outcomeOf(tile: FileTile, kinds: readonly string[]): TileOutcome {
  if (tile.state === "image_missing") return { state: "unread", reason: "image_missing" };
  if (!tile.reply) return { state: "unread", reason: "stopped" };
  return readTileAnswer(tile.reply, { code: tile.code, kinds, width: tile.picture.width, height: tile.picture.height });
}

/** What the answers say of the sheet, at a confidence: the objects, the zones left unread, and whether it looked at all. */
export function readObjectsOf(file: ObjectReadingFile, sureConfidence: number) {
  const inked = file.tiles.filter((tile) => tile.state === "waiting" || tile.state === "image_missing");
  const outcomes = inked.map((tile) => ({ tile, outcome: outcomeOf(tile, file.kinds) }));
  const readings: TileReading[] = outcomes.flatMap(({ tile, outcome }) => (outcome.state === "read"
    ? [{ tile: tile.tile, frame: tile.frame, denominator: tile.denominator, framePx: tile.picture.frame, points: outcome.points }] : []));
  const page: PageSize = file.page_size;
  const unread = outcomes.flatMap(({ tile, outcome }) => (outcome.state === "unread" ? [{ tile: tile.tile, reason: outcome.reason, frame: tile.frame as NormalBox }] : []));
  const count = (state: FileTile["state"]) => file.tiles.filter((tile) => tile.state === state).length;
  const zones: ReadZones = { total: file.tiles.length, blank: count("blank"), masked: count("masked"), read: readings.length,
    unread: unread.map(({ tile, reason }) => ({ tile, reason })) };
  return { ...mergeTiles(readings, page, sureConfidence), zones, unreadFrames: unread.map(({ frame }) => frame),
    /** Every zone with ink answered « nothing »: to be read again. */
    nothing: readsNothing(outcomes.map(({ outcome }) => outcome)) };
}

/** What the answers cost; null when one of those received does not say. */
export function costOf(file: ObjectReadingFile) {
  const costs = file.tiles.flatMap((tile) => (tile.reply ? [tile.reply.cost_nano_usd] : []));
  return costs.length === 0 || costs.includes(null) ? null : costs.reduce<number>((sum, cost) => sum + (cost ?? 0), 0);
}
