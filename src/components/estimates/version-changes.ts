import { plural } from "@/lib/text/plural";

/** The totals moved without any line: said by both views of a comparison. */
export const NO_LINE_CHANGED = "Aucune ligne modifiée : l’écart vient de la remise, du coefficient ou de l’arrondi.";

/** « 2 ajouts · 1 suppression · 3 modifications ». */
export function changeCounts({ addedCount, removedCount, modifiedCount }: Readonly<{
  addedCount: number;
  removedCount: number;
  modifiedCount: number;
}>) {
  return [
    plural(addedCount, "ajout"),
    plural(removedCount, "suppression"),
    plural(modifiedCount, "modification"),
  ].join(" · ");
}
