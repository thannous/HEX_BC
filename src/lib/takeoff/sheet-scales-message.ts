import { plural } from "@/lib/text/plural";

/**
 * What « Retenir les échelles renseignées » of the preparation (BatchSheetScales) did: how many sheets were retained
 * with their ratio, how many stay without one (left blank, or carrying several local scales) and in review. None
 * retained changes nothing and is said as such, never as a success.
 */
export function sheetScalesAppliedMessage(retained: number, blank: number, several: number) {
  const without = blank + several;
  const why = [blank ? plural(blank, "non renseignée", "non renseignées") : null,
    several ? `${several} à plusieurs échelles locales` : null].filter(Boolean).join(", ");
  const rest = without ? ` ${plural(without, "feuille reste", "feuilles restent")} sans rapport et en revue (${why}).` : "";
  if (!retained) return `Aucune échelle retenue : la préparation n’a pas changé.${rest}`;
  const kept = retained > 1 ? `${retained} feuilles retenues avec leur rapport d’échelle, intégrées à la préparation.`
    : "1 feuille retenue avec son rapport d’échelle, intégrée à la préparation.";
  return `${kept}${rest}`;
}
