import type { ObjectReadingFile } from "@/lib/takeoff/bench/objects/reading-file";
import type { Point } from "@/lib/takeoff/vectors/geometry";
import type { Database } from "@/types/database";
import { readsNothing, readTileAnswer, type TileOutcome, type UnreadReason } from "./answer";
import { objectTileAnswerSchema, sealedObjectBookSchema, type ObjectReadingStatus, type ObjectReadingStop, type ObjectTileAnswer } from "./contracts";
import { tilePicture, type NormalBox } from "./grid";
import { mergeTiles } from "./merge";
import { zoneCodes } from "./prompt";
import { findsByPoste, kindsOf, type ObjectPoste } from "./publish";

/** A reading and its zones as stored; what is shown of them is derived here each time, never kept a second time. */
type Tables = Database["public"]["Tables"];
export const READING_COLUMNS = "id, plan_file_id, plan_content_sha256, page, page_width, page_height, book, reader, ceiling_nano_usd, state, stop_reason, lease_expires_at, created_by, created_at, finished_at";
export type StoredReading = Pick<Tables["takeoff_object_readings"]["Row"], "id" | "plan_file_id" | "plan_content_sha256" | "page" | "page_width" | "page_height" | "book" | "reader"
  | "ceiling_nano_usd" | "state" | "stop_reason" | "lease_expires_at" | "created_by" | "created_at" | "finished_at">;
export type StoredTile = Omit<Tables["takeoff_object_reading_tiles"]["Row"], "reading_id">;

const pageOf = (reading: StoredReading) => ({ width: reading.page_width, height: reading.page_height });
const enabledKinds = (reading: StoredReading) => sealedObjectBookSchema.parse(reading.book).kinds.filter(({ enabled }) => enabled);
export const frameOf = ({ frame }: StoredTile) => frame as unknown as NormalBox;
const answerOf = ({ answer }: StoredTile): ObjectTileAnswer | null => (answer === null ? null : objectTileAnswerSchema.parse(answer));

/** What the zones answered, the finds merged from those that were read, and what each poste does not know of them. `again`: « Proposer quand même ». */
export function readingFinds(reading: StoredReading, tiles: readonly StoredTile[], postes: readonly ObjectPoste[], again?: readonly string[]) {
  const kinds = enabledKinds(reading).map(({ key }) => key);
  const answered = tiles.flatMap((tile) => {
    const answer = answerOf(tile);
    if (tile.state !== "read" && tile.state !== "unread") return [];
    const outcome: TileOutcome = tile.state === "read" && answer ? readTileAnswer(answer, { code: answer.code, kinds, width: answer.picture.width, height: answer.picture.height })
      : { state: "unread", reason: tile.unread_reason as UnreadReason };
    return [{ tile, answer, outcome }];
  });
  const readings = answered.flatMap(({ tile, answer, outcome }) => (answer && outcome.state === "read"
    ? [{ tile: tile.tile, frame: frameOf(tile), denominator: tile.denominator, framePx: answer.picture.frame, points: outcome.points }] : []));
  const { objects } = mergeTiles(readings, pageOf(reading)), scales = new Map(tiles.map(({ tile, denominator }) => [tile, denominator]));
  const scaled = objects.map((object) => ({ ...object, denominator: scales.get(object.tile)! }));
  const scaleAt = ({ x, y }: Point) => (tiles.find((tile) => { const [x0, y0, x1, y1] = frameOf(tile); return x >= x0 && x <= x1 && y >= y0 && y <= y1; }) ?? tiles[0]).denominator;
  return { outcomes: answered.map(({ outcome }) => outcome), objects, compared: findsByPoste(scaled, postes, pageOf(reading), scaleAt, again) };
}

/** Not ended, and nobody reads it any more. */
export const isInterrupted = (reading: StoredReading, now: number) => reading.state === "reading"
  && !(reading.lease_expires_at !== null && Date.parse(reading.lease_expires_at) > now);

/** `now`: a reading that nobody holds any more is said interrupted. `userId`: who asks. `postes`: where its finds go. */
export function objectReadingStatus(reading: StoredReading, tiles: readonly StoredTile[], { userId, now, postes }: { userId: string; now: number; postes: readonly ObjectPoste[] }): ObjectReadingStatus {
  const { outcomes, objects, compared } = readingFinds(reading, tiles, postes);
  const sum = (column: "cost_nano_usd" | "held_nano_usd") => tiles.reduce((total, tile) => total + tile[column], 0);
  return {
    id: reading.id, planFileId: reading.plan_file_id, page: reading.page,
    state: isInterrupted(reading, now) ? "interrupted" : reading.state as "reading" | "stopped" | "done",
    stopReason: reading.stop_reason as ObjectReadingStop | null,
    mine: reading.created_by === userId,
    tiles: tiles.map((tile) => ({ tile: tile.tile, frame: [...frameOf(tile)], denominator: tile.denominator, state: tile.state as ObjectReadingStatus["tiles"][number]["state"],
      unreadReason: tile.unread_reason as UnreadReason | null, mayReread: tile.state === "unread" && tile.attempts < 2 })),
    objects,
    kinds: kindsOf(enabledKinds(reading), objects, compared),
    nothing: readsNothing(outcomes),
    costNanoUsd: sum("cost_nano_usd"), heldNanoUsd: sum("held_nano_usd"), ceilingNanoUsd: reading.ceiling_nano_usd,
    createdAt: reading.created_at, finishedAt: reading.finished_at,
  };
}

/** The same reading as the bench scores it (takeoff:bench:objects --answers), under the name of its reference. */
export function objectReadingFile(reading: StoredReading, tiles: readonly StoredTile[], document: string): ObjectReadingFile {
  const { provider, model, effort, promptVersion } = reading.reader as Record<"provider" | "model" | "effort" | "promptVersion", string>;
  const codes = zoneCodes(reading.id, tiles.length);
  return {
    schema_version: 1, document, sha256: reading.plan_content_sha256, page: reading.page, page_size: pageOf(reading),
    reader: { provider, model, effort, prompt_version: promptVersion }, kinds: enabledKinds(reading).map(({ key }) => key),
    tiles: tiles.map((tile) => {
      const answer = answerOf(tile), { width, height, framePx } = tilePicture({ frame: frameOf(tile), denominator: tile.denominator }, pageOf(reading));
      return {
        tile: tile.tile, frame: [...frameOf(tile)], denominator: tile.denominator, code: answer?.code ?? codes[tile.tile],
        picture: answer ? answer.picture : { width, height, frame: [...framePx] },
        state: tile.state === "blank" ? tile.state : tile.unread_reason === "image_missing" ? "image_missing" : "waiting",
        // A call lost with the process that sent it left no answer.
        ...((answer || tile.unread_reason === "lost") && { reply: { text: answer?.text ?? null, complete: answer?.complete ?? false,
          cost_nano_usd: tile.held_nano_usd > 0 ? null : tile.cost_nano_usd } }),
      };
    }),
  };
}
