/** Mots de l'annonce d'un total calculé avec des fournitures sans coût (TI-539). */
export function provisionalTotalNotice(missingSupplyCostCount: number): string | null {
  if (missingSupplyCostCount <= 0) return null;
  return missingSupplyCostCount === 1
    ? "Total provisoire et incomplet : 1 fourniture sans coût."
    : `Total provisoire et incomplet : ${missingSupplyCostCount} fournitures sans coût.`;
}
