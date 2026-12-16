import { z } from "zod";
import { compareDimension, dimensionUnits, sheetDimensions } from "@/lib/takeoff/sheet-dimension";
import type { activeSheet } from "./takeoff-tool-context";

export const dimensionInput = z.strictObject({
  controle: z.uuid().describe("Référence controleCote de la feuille affichée par ouvrir_preuve_ecart ou lire_contexte_metre."),
  cote: z.number().positive().max(999_999_999).multipleOf(0.001).describe("Cote de longueur lue sur le dessin, sans utiliser le total du poste."),
  unite: z.enum(dimensionUnits).describe("Unité explicitement indiquée par le plan."),
});

// The capability is valid only on the same painted sheet. Reopening the exact same PDF creates a new visit.
export function createDimensionCheck(read: () => ReturnType<typeof activeSheet>) {
  let issued: { owner: object; signature: string; controle: string } | undefined;
  function candidate() {
    const current = read();
    if (!current?.sheet.affiche) return;
    const { line, proof, sheet, owner } = current;
    const dimension = sheetDimensions(line).find(d => d.answerId === proof.answerId &&
      d.revision === proof.answerRevision && d.page === sheet.page);
    if (!dimension) return;
    const signature = JSON.stringify([line.itemId, dimension]);
    if (issued?.owner !== owner || issued.signature !== signature) {
      issued = { owner, signature, controle: crypto.randomUUID() };
    }
    return { dimension, sheet, controle: issued.controle };
  }
  return {
    offer() {
      const current = candidate();
      return current ? { controleCote: { controle: current.controle, mesureFeuille: current.dimension.quantity,
        unite: current.dimension.unit } } : {};
    },
    compare(input: unknown) {
      const parsed = dimensionInput.safeParse(input);
      if (!parsed.success || Math.round(parsed.data.cote * 1000) / 1000 !== parsed.data.cote) return { erreur: "Indiquez le contrôle, une cote positive lisible (trois décimales au plus) et son unité de longueur." };
      const current = candidate();
      if (!current || parsed.data.controle !== current.controle) {
        return { erreur: "Contrôle indisponible sur cette feuille. Relisez le contexte du métré et vérifiez le plan affiché." };
      }
      return { plan: current.sheet.nom, page: current.sheet.page, ...compareDimension(current.dimension, parsed.data.cote, parsed.data.unite) };
    },
  };
}
