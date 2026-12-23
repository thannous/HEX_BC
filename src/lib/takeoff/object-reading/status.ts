import type { ObjectReadingFile } from "@/lib/takeoff/bench/objects/reading-file";
import type { Database } from "@/types/database";
import { readsNothing, readTileAnswer, type TileOutcome, type UnreadReason } from "./answer";
import { objectTileAnswerSchema, sealedObjectBookSchema, type ObjectReadingStatus, type ObjectReadingStop, type ObjectTileAnswer } from "./contracts";
import { tilePicture, type NormalBox } from "./grid";
import { mergeTiles } from "./merge";
import { zoneCodes } from "./prompt";

/** A reading and its zones as stored; what is shown of them is derived here each time, never kept a second time. */
type Tables = Database["public"]["Tables"];
export const READING_COLUMNS = "id, plan_file_id, plan_content_sha256, page, page_width, page_height, book, reader, ceiling_nano_usd, state, stop_reason, lease_expires_at, created_by, created_at, finished_at";
export type StoredReading = Pick<Tables["takeoff_object_readings"]["Row"], "id" | "plan_file_id" | "plan_content_sha256" | "page" | "page_width" | "page_height" | "book" | "reader"
  | "ceiling_nano_usd" | "state" | "stop_reason" | "lease_expires_at" | "created_by" | "created_at" | "finished_at">;
export type StoredTile = Omit<Tables["takeoff_object_reading_tiles"]["Row"], "reading_id">;

const pageOf = (reading: StoredReading) => ({ width: reading.page_width, height: reading.page_height });
const enabledKinds = (reading: StoredReading) => sealedObjectBookSchema.parse(reading.book).kinds.filter(({ enabled }) => enabled).map(({ key }) => key);
const frameOf = ({ frame }: StoredTile) => frame as unknown as NormalBox;
const answerOf = ({ answer }: StoredTile): ObjectTileAnswer | null => (answer === null ? null : objectTileAnswerSchema.parse(answer));

/** `now`: a reading that nobody holds any more is said interrupted. `userId`: who asks. */
export function objectReadingStatus(reading: StoredReading, tiles: readonly StoredTile[], { userId, now }: { userId: string; now: number }): ObjectReadingStatus {
  const kinds = enabledKinds(reading);
  const answered = tiles.flatMap((tile) => {
    const answer = answerOf(tile);
    if (tile.state !== "read" && tile.state !== "unread") return [];
    const outcome: TileOutcome = tile.state === "read" && answer ? readTileAnswer(answer, { code: answer.code, kinds, width: answer.picture.width, height: answer.picture.height })
      : { state: "unread", reason: tile.unread_reason as UnreadReason };
    return [{ tile, answer, outcome }];
  });
  const readings = answered.flatMap(({ tile, answer, outcome }) => (answer && outcome.state === "read"
    ? [{ tile: tile.tile, frame: frameOf(tile), denominator: tile.denominator, framePx: answer.picture.frame, points: outcome.points }] : []));
  const sum = (column: "cost_nano_usd" | "held_nano_usd") => tiles.reduce((total, tile) => total + tile[column], 0);
  const held = reading.lease_expires_at !== null && Date.parse(reading.lease_expires_at) > now;
  return {
    id: reading.id, planFileId: reading.plan_file_id, page: reading.page,
    state: reading.state === "reading" && !held ? "interrupted" : reading.state as "reading" | "stopped" | "done",
    stopReason: reading.stop_reason as ObjectReadingStop | null,
    mine: reading.created_by === userId,
    tiles: tiles.map((tile) => ({ tile: tile.tile, frame: [...frameOf(tile)], denominator: tile.denominator, state: tile.state as ObjectReadingStatus["tiles"][number]["state"],
      unreadReason: tile.unread_reason as UnreadReason | null, mayReread: tile.state === "unread" && tile.attempts < 2 })),
    objects: mergeTiles(readings, pageOf(reading)).objects,
    nothing: readsNothing(answered.map(({ outcome }) => outcome)),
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
    reader: { provider, model, effort, prompt_version: promptVersion }, kinds: enabledKinds(reading),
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
