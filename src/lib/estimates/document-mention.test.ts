import { describe, expect, it } from "vitest";
import { documentLine, steelGradeParts } from "./document-mention";

describe("Mentions du devis", () => {
  it.each(["Pose seule - Compteur", "Compteur – pose seule", "Compteur POSE SEULE"])(
    "déplace une mention isolée de « %s »", title => {
      expect(documentLine(title, "priced", true)).toMatchObject({ mention: "pose_only", title: "Compteur" });
    });

  it("conserve le texte descriptif, sans déduire une nature à partir des mots du titre", () => {
    expect(documentLine("Forfait pour la pose seule", "priced", true).title).toBe("Forfait pour la pose seule");
    expect(documentLine("Socle hors lot", "priced", false).mention).toBeUndefined();
    expect(documentLine("Pose seule - Pompe", "priced", false)).toMatchObject({ title: "Pose seule - Pompe", mention: undefined });
    expect(documentLine("Pompe", "included", true)).toMatchObject({ mention: "pose_only", unpricedTotal: "Inclus" });
    expect(documentLine("Accessoire", "not_priced", false).unpricedTotal).toBe("Non chiffrée");
  });

  it("encadre le préfixe explicite de fourniture, jamais la seule absence de pose", () => {
    const title = "FOURNITURE SEULE - Filtre pour arrivée générale";
    expect(documentLine(title, "priced", false)).toMatchObject({ mention: "supply_only", title: "Filtre pour arrivée générale" });
    expect(documentLine(title, "for_memory", false)).toMatchObject({ mention: "for_memory", title });
    expect(documentLine(title, undefined, false)).toMatchObject({ mention: undefined, title });
    for (const freeText of ["Filtre", "Fourniture seule du filtre", "Filtre - FOURNITURE SEULE", "FOURNITURE SEULE - "]) {
      expect(documentLine(freeText, "priced", false)).toMatchObject({ mention: undefined, title: freeText });
    }
  });

  it("met en évidence la nuance saisie sans en inventer une", () => {
    expect(steelGradeParts("Tube P235TR1 DN150")).toEqual({ before: "Tube ", grade: "P235TR1", after: " DN150" });
    expect(steelGradeParts("Tube DN150")).toBeNull();
    expect(steelGradeParts("Code XP235TR12")).toBeNull();
  });
});
