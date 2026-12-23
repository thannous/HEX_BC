import type { ObjectKindHold, ObjectReadingStatus } from "./contracts";
import type { PageSize } from "./grid";
import type { Point } from "@/lib/takeoff/vectors/geometry";
import { newObjects, type FoundObject, type KnownMark, type ScaledObject } from "./merge";

/**
 * What a reading found, against what the postes already hold: the same comparison tells the screen what each kind became
 * and names what is published, so that they cannot disagree. The database (publish_takeoff_object_marks) decides again.
 */

/** A poste the kinds of a reading go to, as public.read_takeoff_object_postes tells it. `item_id` null: the kinds without one. */
export type ObjectPoste = {
  item_id: string | null; kinds: string[]; label: string | null;
  /** The poste's present reading of this plan, and the revision of its marks. */
  answer_id: string | null; marks_revision: number | null;
  held: Exclude<ObjectKindHold, "no_poste" | "off"> | null;
  /** The marks that wait for a person on it, on this sheet. */
  to_check: number;
  /** The finds nobody decided yet on the poste its kinds went to before, and the reading each comes from: they follow the kind. */
  elsewhere: ReadonlyArray<{ reading: string; kind: string; tile: number; rank: number; x: number; y: number; question: boolean; confidence: number }>;
  marks: KnownMark[];
};
/** `reading`: the earlier one that saw it, when it is not the reading published. */
type Find = ScaledObject & { reading?: string };
type PosteFinds = { poste: ObjectPoste; finds: Find[] };

/**
 * The finds that each poste does not know yet. The kinds of one poste are compared together: a mark stands for one find.
 * What an earlier reading had proposed on the poste that a kind leaves goes along, unless this reading saw it too: nothing
 * is taken from a poste without arriving on the other. `scaleAt`: the scale of the sheet at a point.
 */
export const findsByPoste = (found: readonly ScaledObject[], postes: readonly ObjectPoste[], page: PageSize, scaleAt: (point: Point) => number): PosteFinds[] =>
  postes.map((poste) => {
    const own: Find[] = found.filter(({ kind }) => poste.kinds.includes(kind));
    const moved = poste.elsewhere.map(({ x, y, question, ...find }): Find => ({ ...find, point: { x, y }, doubt: question ? "confidence" : null, denominator: scaleAt({ x, y }) }));
    const unseen = newObjects(moved, own.map(({ kind, point }) => ({ kind, places: [point] })), page);
    return { poste, finds: newObjects([...own, ...unseen], poste.marks, page) };
  });

/** What a person ended themselves: the page verified, the poste decided or sent. */
const CLOSED = ["verified", "decided", "sent"] as const;

export function kindsOf(kinds: ReadonlyArray<{ key: string; label: string }>, found: readonly FoundObject[], compared: readonly PosteFinds[]): ObjectReadingStatus["kinds"] {
  return kinds.map(({ key, label }) => {
    const own = found.filter(({ kind }) => kind === key), to = compared.find(({ poste }) => poste.kinds.includes(key));
    const toPropose = to ? to.finds.filter(({ kind }) => kind === key).length : own.length;
    const held = !to ? "off" : to.poste.item_id === null ? "no_poste" : to.poste.held;
    return { key, label, objects: own.length, questions: own.filter(({ doubt }) => doubt !== null).length,
      itemId: to?.poste.item_id ?? null, poste: to?.poste.label ?? null, toPropose, held: toPropose > 0 ? held : null,
      toCheck: to?.poste.to_check ?? 0, checked: toPropose === 0 && to?.poste.to_check === 0 && CLOSED.some((closed) => closed === to.poste.held) };
  });
}

const inside = (value: number) => Math.min(1, Math.max(0, value));

/** What public.publish_takeoff_object_marks takes. `again`: the kinds the person asks to propose on a poste they decided or verified. */
export function publicationOf(compared: readonly PosteFinds[], again: readonly string[] = []) {
  return compared.flatMap(({ poste, finds }) => {
    const asked = poste.kinds.some((kind) => again.includes(kind)) && (poste.held === "decided" || poste.held === "verified");
    if (poste.answer_id === null || (poste.held !== null && !asked) || (finds.length === 0 && poste.elsewhere.length === 0)) return [];
    return [{ answer_id: poste.answer_id, revision: poste.marks_revision, elsewhere: poste.elsewhere.length, again: asked,
      marks: finds.map(({ reading, kind, tile, rank, point, doubt, confidence }) => ({ reading, kind, tile, rank, x: inside(point.x), y: inside(point.y), question: doubt !== null, confidence })) }];
  });
}
