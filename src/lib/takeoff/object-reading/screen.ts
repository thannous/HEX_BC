import { euroCentsForUsd, NANO_USD_PER_CENT } from "@/lib/ai/request-ceilings";
import { euroInputFromCents } from "@/lib/money";
import { exampleKey, roundCeiling, type ObjectBook, type ObjectReadingPreview, type ObjectReadingRefusal, type ObjectReadingStatus } from "./contracts";
import { inSingular, OBJECT_KIND_KEY } from "./kinds";

/** What « Compter les objets » derives from the book and from a reading, apart from its rendering. */

type Kind = ObjectBook["kinds"][number];
export type ObjectTile = ObjectReadingStatus["tiles"][number];
export type FoundKind = ObjectReadingStatus["kinds"][number];
/** What a reading already there is asked that costs: the rest of its zones, or some of them again. */
export type AskedAgain = { action: "resume" } | { action: "reread"; tiles: number[] };

const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "");
const LINKING_WORDS = new Set(["a", "au", "d", "de", "des", "du", "en", "et", "l", "la", "le", "les", "ou"]);
const wordsOf = (label: string) => label.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const isOwn = (word: string) => !LINKING_WORDS.has(plain(word).toLowerCase());

/** One or two letters that stand for each kind on the plan, all different: a kind is told by them, never by a colour. */
export function kindSigns(kinds: ReadonlyArray<{ key: string; label: string }>): Map<string, string> {
  const signs = new Map<string, string>(), taken = new Set<string>();
  for (const { key, label } of kinds) {
    const words = wordsOf(label), own = words.filter(isOwn);
    const [first = "?", second] = own.length > 0 ? own : words;
    const [initial, ...rest] = [...first];
    const candidates = [...(first.length <= 2 ? [first.toUpperCase()] : []), ...(second ? [`${initial}${second[0]}`.toUpperCase()] : []),
      ...rest.map((letter) => `${initial.toUpperCase()}${letter.toLowerCase()}`), ...kinds.map((_, i) => `${initial.toUpperCase()}${i + 1}`)];
    const sign = candidates.find((candidate) => !taken.has(plain(candidate).toLowerCase())) ?? "?";
    taken.add(plain(sign).toLowerCase());
    signs.set(key, sign);
  }
  return signs;
}

/** A kind the person names themselves: its rule starts from its name. Null when the name says nothing or is already there. */
export function newObjectKind(label: string, kinds: readonly Kind[]): Kind | null {
  const name = label.trim();
  const same = (other: string) => plain(other).trim().toLowerCase() === plain(name).toLowerCase();
  if (!name || kinds.some((kind) => same(kind.label))) return null;
  const words = plain(name).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+|-+$/g, "").slice(0, 32);
  const root = OBJECT_KIND_KEY.test(words) ? words : `sorte-${words || "ajoutee"}`.replace(/-+$/, "");
  const keys = [root, ...kinds.map((_, i) => `${root}-${i + 2}`)];
  return { key: keys.find((key) => !kinds.some((kind) => kind.key === key))!, label: name, counts: name, excludes: "", itemId: null, enabled: true, examples: [] };
}

/** The postes a kind's name is found in, written « Lavabo », « Lavabos » or « Lavabos suspendus ». */
export function postesLike<Poste extends { label: string }>(label: string, postes: readonly Poste[]): Poste[] {
  const roots = (text: string) => wordsOf(inSingular(plain(text).toLowerCase())).filter(isOwn), words = roots(label);
  return words.length === 0 ? [] : postes.filter((poste) => { const own = new Set(roots(poste.label)); return words.every((word) => own.has(word)); });
}

/** The same book, whichever revision it is read under. */
export const isSameBook = (one: ObjectBook, other: ObjectBook) => JSON.stringify({ ...one, revision: 0 }) === JSON.stringify({ ...other, revision: 0 });

/** What was added on this screen since `before` (masks, examples, kinds), put over the book as somebody else left it. */
export function withAdditions(stored: ObjectBook, before: ObjectBook, mine: ObjectBook): ObjectBook {
  const missing = <Entry,>(from: readonly Entry[], ...known: ReadonlyArray<readonly Entry[]>) => from.filter((entry) => !known.some((list) => list.some((other) => JSON.stringify(other) === JSON.stringify(entry))));
  const examplesOf = (book: ObjectBook, key: string) => book.kinds.find((kind) => kind.key === key)?.examples ?? [];
  const framed = (key: string) => examplesOf(mine, key).filter((example) => ![before, stored].some((book) => examplesOf(book, key).some((other) => exampleKey(other) === exampleKey(example))));
  return { ...stored, masks: [...stored.masks, ...missing(mine.masks, before.masks, stored.masks)],
    kinds: [...stored.kinds.map((kind) => ({ ...kind, examples: [...kind.examples, ...framed(kind.key)] })),
      ...mine.kinds.filter(({ key }) => ![before, stored].some((book) => book.kinds.some((kind) => kind.key === key)))] };
}

/** An amount to have in mind: whole euros from 3 €, cents below. */
export function aboutEuros(cents: number) {
  return cents >= 300 ? `${Math.round(cents / 100)} €` : `${euroInputFromCents(cents)} €`;
}

/**
 * The zones a reading sends, how many it is done with, and those nobody read: the ones it could not and, once it no
 * longer runs, the ones that still wait.
 */
export function readingProgress({ tiles, state }: { tiles: readonly ObjectTile[]; state: ObjectReadingStatus["state"] }) {
  const sent = tiles.filter((tile) => tile.state !== "blank");
  return { total: sent.length, done: sent.filter((tile) => tile.state !== "waiting").length,
    unread: sent.filter((tile) => tile.state === "unread" || tile.state === "waiting" && state !== "reading") };
}

const euroCents = (nanoUsd: number) => euroCentsForUsd(Math.ceil(nanoUsd / NANO_USD_PER_CENT));
export const paidEuroCents = ({ costNanoUsd, heldNanoUsd }: Pick<ObjectReadingStatus, "costNanoUsd" | "heldNanoUsd">) => euroCents(costNanoUsd + heldNanoUsd);

/** What reading some more zones should cost, from those already read; null before the first one. */
export function moreZonesEuroCents(status: Pick<ObjectReadingStatus, "state" | "tiles" | "costNanoUsd">, zones: number) {
  const { done } = readingProgress(status);
  return done > 0 && status.costNanoUsd > 0 ? euroCents(status.costNanoUsd / done * zones) : null;
}

/**
 * What a reading already there would still cost for what it is asked, and the ceiling to offer for all of it: what was
 * spent or may still be, those zones, and the margin a whole sheet is offered with, which holds the most one zone may cost.
 */
export function againEuroCents(status: Pick<ObjectReadingStatus, "state" | "tiles" | "costNanoUsd" | "heldNanoUsd">, again: AskedAgain,
  { estimateEuroCents: price, ceilingEuroCents: ceiling, maxCeilingEuroCents: most }: Pick<ObjectReadingPreview, "estimateEuroCents" | "ceilingEuroCents" | "maxCeilingEuroCents">) {
  const { total, done } = readingProgress(status), zones = again.action === "reread" ? again.tiles.length : total - done;
  const estimate = moreZonesEuroCents(status, zones) ?? Math.ceil(price * zones / total);
  return { estimateEuroCents: estimate, ceilingEuroCents: Math.min(most, roundCeiling(paidEuroCents(status) + estimate + ceiling - price)) };
}

/** The one thing to do next with what a kind gave; null: nothing, its sentence says why. */
export type KindStep = "check" | "link" | "again" | "propose";
export function kindStep({ objects, toPropose, held }: Pick<FoundKind, "objects" | "toPropose" | "held">, ended: boolean): KindStep | null {
  if (objects === 0 || held === "off" || held === "sent" || held === "not_ready" || held === "plan_replaced") return null;
  if (held === "decided" || held === "verified") return "again";
  if (held !== null) return "link";
  if (toPropose === 0) return "check";
  return ended ? "propose" : null;
}

/** What gets the person past a refusal; none: its sentence is all there is to say. `anew`: only another reading of the sheet. */
export type WayOut = "key" | "scale" | "mask" | "book" | "reload_book" | "price" | "anew" | "follow" | "retry" | "reopen";
const WAYS_OUT: Partial<Record<ObjectReadingRefusal, WayOut>> = {
  TAKEOFF_OBJECTS_KEY_REQUIRED: "key", TAKEOFF_OBJECTS_SCALE_REQUIRED: "scale", TAKEOFF_OBJECTS_TOO_MANY_ZONES: "mask",
  TAKEOFF_OBJECTS_NO_KIND: "book", TAKEOFF_OBJECTS_EXAMPLE_GONE: "book", TAKEOFF_OBJECTS_EXAMPLE_UNDRAWN: "book", TAKEOFF_OBJECTS_NOTHING_TO_READ: "book",
  TAKEOFF_OBJECTS_POSTE_UNKNOWN: "reload_book", TAKEOFF_OBJECTS_BOOK_STALE: "reload_book", TAKEOFF_OBJECTS_BOOK_CHANGED: "reload_book",
  TAKEOFF_OBJECTS_SHEET_CHANGED: "price", TAKEOFF_OBJECTS_CEILING_TOO_HIGH: "price", TAKEOFF_OBJECTS_READER_CHANGED: "anew",
  TAKEOFF_OBJECTS_RUNNING: "follow",
  TAKEOFF_OBJECTS_HELD: "retry", TAKEOFF_OBJECTS_MARKS_CHANGED: "retry",
  TAKEOFF_OBJECTS_PLAN_REPLACED: "reopen", TAKEOFF_OBJECTS_PLAN_UNKNOWN: "reopen", TAKEOFF_OBJECTS_INVALID: "reopen",
  TAKEOFF_OBJECTS_NOT_FOUND: "reopen", TAKEOFF_OBJECTS_INTENT_CONFLICT: "reopen",
};
const NO_WAY_OUT: readonly string[] = ["TAKEOFF_OBJECTS_DISABLED", "TAKEOFF_OBJECTS_NOT_LOCAL", "TAKEOFF_OBJECTS_FORBIDDEN", "TAKEOFF_OBJECTS_NOT_PAYER", "TAKEOFF_OBJECTS_ATTEMPTS_SPENT",
  "TAKEOFF_OBJECTS_IMAGE_MISSING"] satisfies ObjectReadingRefusal[];

/** `code`: the one the server answered with, null when nothing came back. Another feature's own refusal, as a key changed since, asks for the price again. */
export function wayOut(code: string | null): WayOut | null {
  if (code === null) return "retry";
  return WAYS_OUT[code as ObjectReadingRefusal] ?? (NO_WAY_OUT.includes(code) ? null : code.startsWith("INTERNAL") ? "retry" : "price");
}
