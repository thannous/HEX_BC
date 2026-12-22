import type { TakeoffCountMark } from "./count-marks";
import {
  COUNT_MARK_DUPLICATE_POINTS,
  countMarkReadingsDisagree,
  mayBeSameCountObject,
  symbolSearchDoubts,
  type CountMarkPageSize,
  type CountMarkPoint,
  type CountMarkShown,
} from "./count-marks-view";
import type { PlanBox } from "./plan-bring";

/**
 * A sheet's proposed marks reviewed zone by zone: the sheet cut into a grid the size of its paper allows to read, each
 * mark in the one zone its centre falls in, and, of each zone, the proposals that can be kept together and those that
 * hold a question only the member answers, one by one. A pure model: the panel's map, the plan's veil and the command
 * that keeps a zone read this one rule. Nothing is stored: a zone is done when none of its marks waits for a decision.
 */

/**
 * The part of the sheet one zone shows, in points of the paper: a little under an A4 across, so that its small lettering
 * is read once the zone fills a tablet's plan. An A0 is cut in 5 by 4, an A1 in 3 by 3, an A3 in 2; at most `most` along
 * a side, so that a zone of the map stays as large as a finger.
 */
export const REVIEW_ZONE = { width: 720, height: 600, most: 6 } as const;

export type ReviewZoneGrid = { columns: number; rows: number };

export function reviewZoneGrid(size: CountMarkPageSize): ReviewZoneGrid {
  const cut = (side: number, zone: number) => Math.min(REVIEW_ZONE.most, Math.max(1, Math.round(side / zone) || 1));
  return { columns: cut(size.width, REVIEW_ZONE.width), rows: cut(size.height, REVIEW_ZONE.height) };
}

/** A zone's name, as a plan's own grid says it: its column's letter, its row's number (« B2 »). */
export const reviewZoneName = (index: number, { columns }: ReviewZoneGrid) =>
  `${String.fromCharCode(65 + index % columns)}${Math.floor(index / columns) + 1}`;

export function reviewZoneBox(index: number, { columns, rows }: ReviewZoneGrid): PlanBox {
  const column = index % columns, row = Math.floor(index / columns);
  return { x0: column / columns, y0: row / rows, x1: (column + 1) / columns, y1: (row + 1) / rows };
}

/** The one zone of a point: a point on a border belongs to the zone after it, on the sheet's edge to the last one. */
export function reviewZoneAt(point: CountMarkPoint, { columns, rows }: ReviewZoneGrid) {
  const cell = (value: number, cells: number) => Math.min(cells - 1, Math.max(0, Math.floor(value * cells)));
  return cell(point.y, rows) * columns + cell(point.x, columns);
}

/** A mark that waits for the member: proposed, without its item, or of a newer reading. */
export const isOpenCountMark = ({ state }: Pick<CountMarkShown, "state">) =>
  state === "proposed" || state === "to_attribute" || state === "pending";

/**
 * Why a waiting mark is never kept with its zone: its item is not known; it comes from a reading made after the member's
 * corrections; another mark, kept or waiting, stands where it does; another item already kept it; its readings disagree;
 * the symbol search doubted the copy.
 */
export type CountMarkQuestionKind = "to_attribute" | "pending" | "twin" | "elsewhere" | "disagreement" | "doubt";

function ownQuestion({ mark, state }: CountMarkShown): CountMarkQuestionKind | null {
  if (state === "to_attribute" || state === "pending") return state;
  if (mark?.others.some((other) => other.state === "retained")) return "elsewhere";
  if (countMarkReadingsDisagree(mark?.proposals ?? [])) return "disagreement";
  return symbolSearchDoubts(mark as Pick<TakeoffCountMark, "proposals"> | null).length ? "doubt" : null;
}

/**
 * The question of each waiting mark that has one. Two marks within the database's distance of one object (4 points) ask
 * whether they are one: kept together, they would count it twice, and the command refuses the whole batch.
 */
export function countMarkZoneQuestions(shown: readonly CountMarkShown[], size: CountMarkPageSize) {
  const questions = new Map<string, CountMarkQuestionKind>();
  const present = shown.filter((mark) => mark.state === "retained" || isOpenCountMark(mark));
  // Marks by squares of that distance: a mark's twins are in its square or the eight around it.
  const square = (mark: CountMarkPoint) => [Math.floor(mark.x * size.width / COUNT_MARK_DUPLICATE_POINTS),
    Math.floor(mark.y * size.height / COUNT_MARK_DUPLICATE_POINTS)] as const;
  const squares = new Map<string, CountMarkShown[]>();
  for (const mark of present) {
    const at = square(mark).join(":");
    const held = squares.get(at);
    if (held) held.push(mark);
    else squares.set(at, [mark]);
  }
  const twinned = (mark: CountMarkShown) => {
    const [column, row] = square(mark);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        if (squares.get(`${column + dx}:${row + dy}`)?.some((other) => other !== mark && mayBeSameCountObject(other, mark, size))) return true;
      }
    }
    return false;
  };
  for (const mark of present) {
    if (!isOpenCountMark(mark)) continue;
    const question = ownQuestion(mark) ?? (twinned(mark) ? "twin" : null);
    if (question) questions.set(mark.markId, question);
  }
  return questions;
}

export type ReviewZone = {
  index: number;
  name: string;
  box: PlanBox;
  /** The waiting marks kept together by « Garder ». */
  clear: string[];
  /** The waiting marks looked at one by one, in the page's order. */
  look: string[];
  /** The waiting marks « Écarter » removes: all of them but those of a newer reading, not attributed yet. */
  dismissed: string[];
  /** The marks already kept there, and those already removed. */
  retained: number;
  removed: number;
};

/** The sheet's zones, each with its marks. */
export function reviewZones(shown: readonly CountMarkShown[], size: CountMarkPageSize): ReviewZone[] {
  const grid = reviewZoneGrid(size);
  const zones = Array.from({ length: grid.columns * grid.rows }, (_, index): ReviewZone => ({ index, name: reviewZoneName(index, grid),
    box: reviewZoneBox(index, grid), clear: [], look: [], dismissed: [], retained: 0, removed: 0 }));
  const questions = countMarkZoneQuestions(shown, size);
  for (const mark of shown) {
    const zone = zones[reviewZoneAt(mark, grid)]!;
    if (mark.state === "retained") zone.retained += 1;
    if (mark.state === "removed") zone.removed += 1;
    if (!isOpenCountMark(mark)) continue;
    (questions.has(mark.markId) ? zone.look : zone.clear).push(mark.markId);
    if (mark.state !== "pending") zone.dismissed.push(mark.markId);
  }
  return zones;
}

export const reviewZoneLeft = (zone: Pick<ReviewZone, "clear" | "look">) => zone.clear.length + zone.look.length;

/** The next zone with a mark waiting, after `from` in reading order, then from the top; null when no other has one. */
export function nextOpenReviewZone(zones: readonly ReviewZone[], from: number): number | null {
  for (let step = 1; step < zones.length; step += 1) {
    const zone = zones[(from + step + zones.length) % zones.length]!;
    if (zone.index !== from && reviewZoneLeft(zone)) return zone.index;
  }
  return null;
}

/** From how many waiting marks the review by zones is offered: under it, the list is as quick. */
export const REVIEW_ZONES_FROM = 6;

/** Whether the review by zones helps: enough marks wait, and they stand in more than one zone. */
export function offersReviewZones(shown: readonly CountMarkShown[], size: CountMarkPageSize | null) {
  if (!size) return false;
  const open = shown.filter(isOpenCountMark);
  if (open.length < REVIEW_ZONES_FROM) return false;
  const grid = reviewZoneGrid(size);
  return new Set(open.map((mark) => reviewZoneAt(mark, grid))).size > 1;
}
