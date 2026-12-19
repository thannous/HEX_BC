import { uiString } from "@/components/i18n/ui-copy";
import type { SymbolDoubt } from "@/lib/takeoff/bench/count-pins/symbol-doubts";
import type { IdenticalSymbolsResponse } from "@/lib/takeoff/identical-symbols-contracts";
import type { IdenticalSymbolsBackdrop, IdenticalSymbolsColor, IdenticalSymbolsIntensity } from "@/lib/takeoff/identical-symbols-display";
import { identicalSymbolsShown, type IdenticalSymbolsEdge } from "@/lib/takeoff/identical-symbols-view";
import { symbolDoubtPhrase } from "@/lib/takeoff/symbol-doubt-words";

/**
 * What « Symboles identiques » says: its bar's sentences, its names and labels. Each text is a literal of `uiString`, read
 * by the interface catalogue (scripts/i18n/catalogue.cjs reads the .tsx of src/components) and translated in the
 * member's language when said; a number goes in through its `{field}`. Said when shown, never kept from an earlier
 * language: each is a function.
 */

const fill = (template: string, values: Readonly<Record<string, string | number>>) =>
  template.replace(/\{(\w+)\}/g, (token, key: string) => Object.hasOwn(values, key) ? String(values[key]) : token);

/**
 * The bar's sentence for an answer with copies: « 9 symboles identiques sur cette feuille · 2 copies douteuses, non
 * comptées · 3 écartées : texte différent · 1 dans la légende, non compté »; the tapped symbol alone, « Ce symbole
 * n’apparaît qu’une fois sur cette feuille ». The doubtful and set aside copies are said only when there are some.
 */
export function identicalSymbolsSentence(answer: IdenticalSymbolsResponse) {
  const { counted, doubtful, legend, partial, setAside, unpresented } = identicalSymbolsShown(answer);
  const parts: string[] = [];
  if (counted.length > 1) parts.push(fill(uiString("{count} symboles identiques sur cette feuille"), { count: counted.length }));
  else if (!counted.length) parts.push(uiString("Aucun symbole identique compté sur cette feuille"));
  else if (!doubtful.length && !unpresented && !partial) parts.push(uiString("Ce symbole n’apparaît qu’une fois sur cette feuille"));
  if (doubtful.length === 1) parts.push(uiString("1 copie douteuse, non comptée"));
  else if (doubtful.length) parts.push(fill(uiString("{count} copies douteuses, non comptées"), { count: doubtful.length }));
  if (unpresented === 1) parts.push(uiString("1 autre douteuse non présentée"));
  else if (unpresented) parts.push(fill(uiString("{count} autres douteuses non présentées"), { count: unpresented }));
  if (setAside === 1) parts.push(uiString("1 écartée : texte différent"));
  else if (setAside) parts.push(fill(uiString("{count} écartées : texte différent"), { count: setAside }));
  if (legend.length === 1) parts.push(uiString("1 dans la légende, non compté"));
  else if (legend.length) parts.push(fill(uiString("{count} dans la légende, non comptés"), { count: legend.length }));
  if (partial) parts.push(uiString("résultat partiel"));
  return parts.join(" · ");
}

/** What the bar says while it waits, each sentence saying what to do next. */
export const identicalSymbolsWaiting = {
  armed: () => uiString("Touchez un symbole sur le plan."),
  searching: () => uiString("Recherche des symboles identiques…"),
  framing: () => uiString("Tracez un cadre autour du symbole."),
} as const;

/** What the bar says when the answer holds no copy (what to do next), and whether it offers to frame the symbol. */
export function identicalSymbolsNotice(answer: IdenticalSymbolsResponse, framed: boolean): { text: string; frame: boolean } | null {
  if (answer.occurrences.length) return null;
  if (answer.status === "raster" && !answer.example) return { text: uiString("Ce plan est une image : encadrez le symbole."), frame: true };
  if (answer.status === "unreadable") return { text: uiString("Cette feuille n’a pas pu être lue : encadrez le symbole."), frame: true };
  if (answer.status === "limited") return { text: uiString("Feuille trop chargée : encadrez le symbole de près."), frame: true };
  if (answer.status === "busy") return { text: uiString("Recherche occupée, réessayez dans un instant."), frame: false };
  return { text: framed ? uiString("Aucun symbole dans ce cadre. Encadrez le symbole de plus près.")
    : uiString("Aucun symbole reconnu ici. Touchez le centre du symbole ou encadrez-le."), frame: true };
}

/** The names and labels of the tool's parts. */
export const identicalSymbolsLabels = {
  tool: () => uiString("Symboles identiques"),
  previous: () => uiString("Symbole précédent"),
  next: () => uiString("Symbole suivant"),
  close: () => uiString("Fermer"),
  rectangle: () => uiString("Rectangle du symbole"),
  failure: () => uiString("La recherche des symboles identiques a échoué."),
  frameCloser: () => uiString("Encadrez de près un seul symbole."),
} as const;

/** The copy visited, announced: « Symbole 2 sur 9 ». */
export const identicalSymbolsPosition = (current: number, count: number) =>
  fill(uiString("Symbole {current} sur {count}"), { current, count });

/** A doubtful copy visited, announced with why it is not counted: « Copie douteuse 1 sur 3 : autre taille ». */
export const identicalSymbolsDoubtPosition = (current: number, count: number, doubts: readonly SymbolDoubt[]) =>
  fill(uiString("Copie douteuse {current} sur {count} : {reason}"), { current, count, reason: symbolDoubtPhrase(doubts) });

/** An edge's chip: how many counted copies lie beyond it, and that a press shows the nearest. */
export function identicalSymbolsEdgeLabel(edge: IdenticalSymbolsEdge, count: number) {
  const where = { top: () => uiString("plus haut"), right: () => uiString("à droite"), bottom: () => uiString("plus bas"),
    left: () => uiString("à gauche") }[edge]();
  return fill(count === 1 ? uiString("{count} symbole identique {direction} : montrer le plus proche")
    : uiString("{count} symboles identiques {direction} : montrer le plus proche"), { count, direction: where });
}

/** The « Affichage » panel of the bar: how the copies stand out from the plan. */
export const identicalSymbolsDisplayWords = {
  open: () => uiString("Affichage"),
  title: () => uiString("Affichage des symboles identiques"),
  backdrop: () => uiString("Fond du plan"),
  color: () => uiString("Couleur des symboles"),
  intensity: () => uiString("Intensité du fond"),
  kept: () => uiString("Retenu sur cet appareil"),
  reset: () => uiString("Rétablir"),
} as const;

export const identicalSymbolsBackdropName: Record<IdenticalSymbolsBackdrop, () => string> = {
  fade: () => uiString("Plan estompé"),
  veil: () => uiString("Voile sombre"),
};

export const identicalSymbolsColorName: Record<IdenticalSymbolsColor, () => string> = {
  orange: () => uiString("Orange"),
  navy: () => uiString("Bleu MergeOne"),
  red: () => uiString("Rouge"),
  green: () => uiString("Vert"),
  blue: () => uiString("Bleu vif"),
};

export const identicalSymbolsIntensityName: Record<IdenticalSymbolsIntensity, () => string> = {
  light: () => uiString("Légère"),
  medium: () => uiString("Moyenne"),
  strong: () => uiString("Forte"),
};
