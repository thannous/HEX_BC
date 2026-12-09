/**
 * Majorant du nombre de lignes d'un texte du PDF commercial (Helvetica, react-pdf), pour décider avant la mise en
 * page si un bloc peut rester insécable. Chaque caractère compte 1 em (aucun glyphe WinAnsi d'Helvetica n'est plus
 * large) et les mots passent à la ligne sans césure : le résultat ne sous-estime pas le rendu.
 *
 * Le document ne rend un bloc insécable que si ce majorant tient dans une demi-page : le bloc tient alors sur une page,
 * avec de la marge, et n'est jamais rogné. Au-delà, il se coupe.
 */
export function maxPdfTextLines(text: string, widthPt: number, fontPt: number): number {
  const perLine = Math.max(1, Math.floor(widthPt / fontPt));
  let lines = 0;
  for (const paragraph of text.split(/\r\n|\r|\n/u)) {
    lines += 1;
    let used = 0;
    // Seuls l'espace et la tabulation séparent les mots : l'espace insécable n'autorise aucun retour à la ligne.
    for (const word of paragraph.split(/[ \t]+/u)) {
      const length = Array.from(word).length;
      if (length === 0) continue;
      const needed = used === 0 ? length : used + 1 + length;
      if (needed <= perLine) {
        used = needed;
        continue;
      }
      if (used > 0) lines += 1;
      // Un mot plus long qu'une ligne en occupe plusieurs.
      const extra = Math.ceil(length / perLine) - 1;
      lines += extra;
      used = length - extra * perLine;
    }
  }
  return lines;
}
