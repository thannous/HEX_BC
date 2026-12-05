import Link from "next/link";

import { ITEM_COMPARISON_LABELS, type ItemListOrigin } from "@/lib/takeoff/item-comparison";
import { formatItemCount } from "@/lib/takeoff/item-table-labels";

/**
 * Where the list of items comes from, said once under the table's title, with the way to the whole list. The sources'
 * own sentence when it is known (« Aucun DPGF dans le dossier : liste issue du gabarit… »); otherwise what a list made
 * from no DPGF means for the comparison. The revision joins it, and the count when the sentence does not already say it.
 */
export function ItemListOriginLine({ originLine, listOrigin, hasReferences, list, href }: {
  originLine: string | null | undefined;
  listOrigin: ItemListOrigin | null | undefined;
  hasReferences: boolean;
  list: { revision: number; itemCount: number };
  href: string;
}) {
  const fromNoDpgf = Boolean(listOrigin) && listOrigin !== "dpgf";
  const comparison = fromNoDpgf
    ? hasReferences ? ITEM_COMPARISON_LABELS.noDpgfListWithReferences : ITEM_COMPARISON_LABELS.noDpgfList : null;
  // With the sources' sentence, only the part that adds something: some items carry a DPGF quantity and are compared.
  const sentence = originLine
    ? [originLine, fromNoDpgf && hasReferences ? "Seuls les postes qui portent une quantité prévue sont comparés." : null]
      .filter(Boolean).join(" ")
    : comparison;
  const count = formatItemCount(list.itemCount, "poste", "postes");
  const countSaid = originLine?.includes(`${list.itemCount} poste`) ?? false;
  return (
    <p className="text-sm text-muted-foreground" data-testid="poste-origine">
      {sentence ? <>{sentence} </> : null}
      Liste des postes · révision {list.revision}{countSaid ? null : ` · ${count}`} ·{" "}
      <Link className="text-foreground underline underline-offset-2" href={href}>Voir la liste des postes</Link>
    </p>
  );
}
