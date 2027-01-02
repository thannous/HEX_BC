import { describe, expect, it } from "vitest";
import { documentLine } from "./document-mention";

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
});
