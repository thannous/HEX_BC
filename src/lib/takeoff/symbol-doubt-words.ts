import type { SymbolDoubt } from "./bench/count-pins/symbol-doubts";

/**
 * Why a copy of a symbol is asked rather than counted (symbol-doubts.ts), in the member's words: what « Symboles
 * identiques » announces of a doubtful copy, what the search across sheets says of a candidate in its review.
 */
export const SYMBOL_DOUBT_WORDS: Record<SymbolDoubt, string> = {
  pen: "trait d’une autre couleur",
  size: "autre taille",
  fill: "rempli au lieu de creux, ou l’inverse",
  notext: "sans le texte du symbole",
  text: "texte ou marque en plus",
  stroke: "hachures ou trait fragmenté",
  hidden: "partie cachée ou manquante",
};

/** The doubts of a copy, said in one phrase: « trait d’une autre couleur, autre taille ». */
export const symbolDoubtPhrase = (doubts: readonly SymbolDoubt[]) => doubts.map((doubt) => SYMBOL_DOUBT_WORDS[doubt]).join(", ");

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * What a page of a symbol search left to check, in one line, each part only when there is some: « 3 copies douteuses à
 * vérifier · 12 autres douteuses non présentées · 2 écartées : texte différent ».
 */
export function symbolDoubtSummary(page: { doubtful: number; unpresented?: number; setAside?: number }) {
  return [
    page.doubtful ? count(page.doubtful, "copie douteuse à vérifier", "copies douteuses à vérifier") : "",
    page.unpresented ? count(page.unpresented, "autre douteuse non présentée", "autres douteuses non présentées") : "",
    page.setAside ? count(page.setAside, "écartée : texte différent", "écartées : texte différent") : "",
  ].filter(Boolean).join(" · ");
}
