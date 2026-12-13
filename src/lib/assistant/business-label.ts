/** Names from the current question or from a component, never an expression or a selector. */
export function businessLabel(value: string) {
  return value.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase("fr")
    .replace(/œ/g, "oe").replace(/([^\d])([\d])/g, "$1 $2")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Accept French plurals in spoken line names. DN 5 must not match DN 50. */
function lineWords(value: string) {
  return businessLabel(value).split(" ").map(word => word.length > 3 ? word.replace(/s$/, "") : word).join(" ");
}

export function mentionsBusinessLabel(question: string, label: string) {
  const words = lineWords(label);
  return Boolean(words) && (" " + lineWords(question) + " ").includes(" " + words + " ");
}

/** Refuse ambiguity, including identical titles in different lots. */
export function findBusinessLine<T extends { title: string }>(lines: readonly T[], title: string | null) {
  const matches = title ? lines.filter(row => mentionsBusinessLabel(row.title, title)) : lines;
  if (matches.length > 1) return "Plusieurs lignes correspondent. Sélectionnez la ligne dans le devis ou précisez son libellé complet.";
  if (!matches.length) return "Aucune ligne ne correspond. Vérifiez le libellé et la version du devis.";
  return matches[0];
}
