import {
  entryAgrees,
  formatHandFigure,
  formatHandQuantity,
  handMeasureNote,
  HAND_MEASURE_SENTENCES as SAY,
  quantityInUnit,
  retainBlocked,
} from "@/lib/takeoff/plan-traces/hand-measures";

import { exclusionSentence, flaggedSentence, noteWithBandSentence, type SharedBandExclusion } from "@/lib/takeoff/shared-bands/bands";

import type { HandMeasuresContextValue } from "./handMeasuresContext";

/**
 * What « retenir » offers on the poste's tracés of this plan, read once for every place that offers it (the measures'
 * panel, the poste's window): nothing; a sentence that says why not (a unit the tracés do not serve, a tracé without a scale,
 * a total that rounds to nothing); or the total in the poste's unit, the entry it already has here, and the gesture that
 * opens the entry prefilled. One rule, so two places never disagree on what may be retained.
 */
export type HandRetainState =
  | { kind: "none" }
  | { kind: "unit"; sentence: string }
  | { kind: "blocked"; sentence: string }
  | {
    kind: "offer";
    /** « 12,40 m », in the poste's own unit as written. */
    shown: string;
    /** The poste's entry on this plan, and whether it says the same as the tracés. */
    entry: { quantity: number; unit: string } | null;
    agrees: boolean | null;
    /** Why the entry cannot be opened here (the member's right, the plan's state); null when it can. */
    refusal: string | null;
    affaireEntry: boolean;
    /** A command or its read is under way: the total may be about to change. */
    settling: boolean;
    open: () => void;
  };

/** The note, with what the shared bands left out of the total said after it, kept within the entry's 500 characters. */
function bandedNote(note: string, excluded: SharedBandExclusion | null) {
  if (!excluded || !(excluded.excluded > 0)) return note;
  return noteWithBandSentence(note, exclusionSentence(excluded));
}

export function handRetainState(hand: HandMeasuresContextValue): HandRetainState {
  const retain = hand.retain;
  const sum = hand.total && !("refused" in hand.total) ? hand.total : null;
  if (!retain || !sum || hand.frozen) return { kind: "none" };
  if (hand.excluded?.planAreaSurface) return { kind: "blocked", sentence: "Vérifiez la surface dans le périmètre affiché et saisissez sa quantité dans la revue." };
  const quantity = quantityInUnit(sum.total, hand.unit);
  if (quantity === null) return { kind: "unit", sentence: SAY.unitNotServed };
  // A partial total, or one that rounds to nothing, is not retained.
  const blocked = retainBlocked(sum, quantity);
  if (blocked) return { kind: "blocked", sentence: blocked };
  // A surface whose part in a band cannot be told exactly: no total that might count the band twice.
  if (hand.excluded?.flagged) return { kind: "blocked", sentence: flaggedSentence(hand.excluded.flagged) };
  const entry = retain.entry;
  return {
    kind: "offer", shown: formatHandQuantity(quantity, hand.unit), entry, agrees: entry ? entryAgrees(entry, sum.total, hand.unit) : null,
    refusal: retain.refusal, affaireEntry: retain.affaireEntry, settling: hand.settling,
    open: () => retain.onRetain({ quantity: formatHandFigure(quantity), unit: hand.unit,
      note: bandedNote(handMeasureNote({ counted: sum.counted, pages: hand.measuredPages, provenances: sum.provenances, leftOut: sum.leftOut }),
        hand.excluded) }),
  };
}
