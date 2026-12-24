import { ITEM_COMPARISON_LABELS, type ItemListOrigin } from "@/lib/takeoff/item-comparison";

/**
 * Where the list of items comes from, said once under the table's title. The sources' own sentence when it is known
 * (« Aucun DPGF dans le dossier : liste issue du gabarit… »); otherwise what a list made from no DPGF means for the
 * comparison. The revision joins it: the page's head leads to the whole list, and the table's foot counts it.
 */
export function ItemListOriginLine({ originLine, listOrigin, hasReferences, list }: {
  originLine: string | null | undefined;
  listOrigin: ItemListOrigin | null | undefined;
  hasReferences: boolean;
  list: { revision: number };
}) {
  const fromNoDpgf = Boolean(listOrigin) && listOrigin !== "dpgf";
  const comparison = fromNoDpgf
    ? hasReferences ? ITEM_COMPARISON_LABELS.noDpgfListWithReferences : ITEM_COMPARISON_LABELS.noDpgfList : null;
  // With the sources' sentence, only the part that adds something: some items carry a DPGF quantity and are compared.
  const sentence = originLine
    ? [originLine, fromNoDpgf && hasReferences ? "Seuls les postes qui portent une quantité prévue sont comparés." : null]
      .filter(Boolean).join(" ")
    : comparison;
  return (
    <p className="text-sm text-muted-foreground" data-testid="poste-origine">
      {sentence ? <>{sentence} </> : null}
      Révision {list.revision}
    </p>
  );
}
