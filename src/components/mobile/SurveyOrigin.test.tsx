import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { SurveyOrigin } from "./SurveyOrigin";

const stated = () => ({ ...document.documentElement.dataset });

describe("SurveyOrigin", () => {
  afterEach(() => {
    for (const key of Object.keys(document.documentElement.dataset)) delete document.documentElement.dataset[key];
  });

  it("states the affaire and the poste shown, and takes them back when the page leaves", () => {
    const affaire = render(<SurveyOrigin affaireId="a-1" affaire="Résidence fictive" />);
    const poste = render(<SurveyOrigin posteId="p-1" poste="Réseau EF" zone="R+1" />);
    expect(stated()).toEqual({ releveAffaireId: "a-1", releveAffaire: "Résidence fictive", relevePosteId: "p-1", relevePoste: "Réseau EF",
      releveZone: "R+1" });
    poste.rerender(<SurveyOrigin posteId="p-2" poste="Évacuation" />);
    expect(stated()).toMatchObject({ relevePosteId: "p-2", relevePoste: "Évacuation", releveZone: "" });
    poste.unmount();
    expect(stated()).toEqual({ releveAffaireId: "a-1", releveAffaire: "Résidence fictive" });
    affaire.unmount();
    expect(stated()).toEqual({});
  });

  it("leaves what the next page already stated when the previous one leaves late", () => {
    const previous = render(<SurveyOrigin affaireId="a-1" affaire="Résidence fictive" />);
    render(<SurveyOrigin affaireId="a-2" affaire="Atelier fictif" />);
    previous.unmount();
    expect(stated()).toEqual({ releveAffaireId: "a-2", releveAffaire: "Atelier fictif" });
  });

  it("leaves the same words the next page stated", () => {
    const previous = render(<SurveyOrigin posteId="p-1" poste="Réseau EF" zone="R+1" />);
    render(<SurveyOrigin posteId="p-2" poste="Réseau EF" zone="R+1" />);
    previous.unmount();
    expect(stated()).toEqual({ relevePosteId: "p-2", relevePoste: "Réseau EF", releveZone: "R+1" });
  });
});
