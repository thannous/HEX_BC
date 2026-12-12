import { describe, expect, it } from "vitest";
import { crossCheck, dossierReview, documentDemands, type Demand } from "./before-send-documents";
import { moneyFor, type Item, type Line } from "./lines";

const item = (id: string, title: string, patch: Partial<Item> = {}) => ({ id, title, quantity: 3, item_type: "line",
  pricing_status: "priced", unit_code: "ml", pu_ht_cents: 3200, ...patch } as Item);
const cctp: Demand = { kind: "CCTP", title: "Calorifuge des conduites", source: "CCTP C · p. 7", access: { exigence: "ex", page: 7 } };
const tube = item("a", "Conduite acier DN25");
const other = item("b", "Clapet anti-retour");
const run = (items: Item[], demands: Demand[], clauses = "") => {
  const dossier = dossierReview();
  dossier.demands = demands;
  crossCheck(dossier, items, items.map(i => ({ id: i.id, name: i.title, priced: i.pricing_status === "priced",
    status: i.pricing_status, qty: i.quantity, pu: i.pu_ht_cents, unit: i.unit_code } as Line)), clauses, moneyFor("EUR"));
  return dossier;
};

describe("Revue des pièces avant envoi", () => {
  it("croise les pièces dans les deux sens et retire le point après correction", () => {
    const result = run([tube], [cctp]);
    expect(result.cards).toContainEqual(expect.objectContaining({ niveau: "alerte", titre: expect.stringContaining("Calorifuge"),
      exigence: "ex", page: 7, constat: expect.stringContaining("p. 7") }));
    expect(result.cards).toContainEqual(expect.objectContaining({ ligne: "a", titre: expect.stringContaining("Justificatif") }));
    expect(run([item("a", "Calorifuge des conduites")], [cctp]).cards).toEqual([]);
  });

  it.each(["excluded", "other_lot", "included", "variant"] as const)("tient compte d’une décision de périmètre (%s)", treatment => {
    const result = run([], [{ ...cctp, treatment }]);
    expect(result.cards.some(c => c.niveau === "alerte")).toBe(false);
    expect(result.cards.some(c => c.niveau === "info")).toBe(true);
  });

  it("ne couvre ni une exclusion périmée ni une obligation sur un autre DN", () => {
    const result = run([tube], [{ ...cctp, treatment: "excluded", outdated: true },
      { ...cctp, title: "Conduite acier DN32", access: { page: 12 } }]);
    expect(result.cards.find(c => c.exigence === "ex")?.niveau).not.toBe("info");
    expect(result.cards.find(c => c.page === 12)?.constat).toMatch(/DN 32.*DN 25/);
  });

  it("ne transforme pas un nom dans les précisions en exclusion ou en couverture", () => {
    expect(run([], [cctp], "Prévoir un calorifuge des conduites").cards[0].niveau).toBe("alerte");
    expect(run([], [cctp], "Hors lot : calorifuge des conduites").cards[0].niveau).toBe("controle");
    expect(run([item("c", cctp.title, { pricing_status: "included" })], [cctp]).cards[0].niveau).toBe("info");
    expect(run([item("c", cctp.title, { pricing_status: "out_of_scope" })], [cctp]).cards[0].niveau).toBe("alerte");
    expect(run([item("c", cctp.title)], [{ ...cctp, treatment: "excluded" }]).cards[0].niveau).toBe("controle");
  });

  it("donne priorité au lien du poste, compare la matière et l’unité sans calculer d’exposition incohérente", () => {
    const demand: Demand = { kind: "DPGF", title: "Conduite cuivre DN 25", source: "DPGF · ligne 22",
      quantity: 10, unit: "u", access: { poste: "p" }, targets: ["a"] };
    const { cards } = run([item("c", demand.title), tube], [demand]);
    const problem = cards.find(c => c.poste === "p");
    expect(problem?.constat).toMatch(/Cuivre.*Acier/i);
    expect(problem?.constat).toMatch(/10 u.*3 ml/);
    expect(problem?.ligne).toBe("a");
    expect(problem?.impactHtCentimes).toBeUndefined();
  });

  it("valorise l’écart d’un métré validé et laisse les ventilations multiples à vérifier", () => {
    const demand: Demand = { kind: "Métré", title: tube.title, source: "Plan R+1 indice B · p. 2",
      quantity: 10, unit: "m", access: { poste: "p", page: 2, plan: "R1" } };
    expect(run([tube], [demand]).cards[0]).toMatchObject({ poste: "p", page: 2, impactHtCentimes: 22400 });
    const check = run([tube, { ...tube, id: "c" }], [demand]).cards.find(c => c.poste === "p");
    expect(check?.lignes).toEqual(["a", "c"]);
    expect(check?.impactHtCentimes).toBeUndefined();
  });

  it("ne rapproche pas des équipements sur un seul attribut technique ou un mot commun", () => {
    const { cards } = run([tube, other], [{ ...cctp, title: "Support acier DN25" }, { ...cctp, title: "Clapet coupe-feu" }]);
    expect(cards.filter(c => c.niveau === "alerte")).toHaveLength(2);
  });

  it("n'écarte ni le présent lot ni une affectation de lot incertaine", () => {
    const demands = documentDemands("CCTP", "cctp.pdf", { page: 4 },
      "La fourniture du disconnecteur est comprise dans le présent lot. Fourniture et pose de robinets par le lot plomberie.");
    expect(run([], demands).cards.map(c => c.niveau)).toEqual(["alerte", "controle"]);
  });

  it("distingue dépose, prestation incomplète et PN et ne valorise pas un lien incertain", () => {
    const work: Demand = { ...cctp, title: "Le titulaire devra prévoir une conduite acier DN 25", unit: "m", quantity: 10 };
    expect(run([item("a", "Dépose de conduite acier DN 25")], [work]).cards[0].niveau).toBe("alerte");
    const price = item("a", "Conduite acier DN25 PN10", { line_nature: "supply_only" });
    const wrong = run([price], [{ ...work, title: "Fourniture et pose de conduites acier DN 25 PN16" }]).cards[0];
    expect(wrong.constat).toMatch(/PN 16.*PN 10.*pose/i);
    for (const point of [wrong, run([item("a", "Support acier DN25")], [{ ...work, targets: ["a"] }]).cards[0],
      run([tube], [{ ...work, targets: ["a", "b"] }]).cards[0]]) {
      expect(point.impactHtCentimes).toBeUndefined();
    }
  });

  it("tient compte du DN d’une exclusion et relève la contradiction avec le devis", () => {
    const clause = "Hors lot : conduite acier DN25";
    expect(run([], [{ ...cctp, title: "Conduite acier DN32" }], clause).cards[0].niveau).toBe("alerte");
    expect(run([tube], [{ ...cctp, title: tube.title }], clause).cards[0].constat).toContain(clause);
  });

  it.each([["Réduction DN40x25", "Réduction DN40x32"], ["Tube inox 316L", "Tube inox 304L"],
    ["Ballon 500 L", "Ballon 200 L"]])("conserve les autres caractéristiques de %s", (title, actual) => {
    expect(run([item("c", actual)], [{ ...cctp, title }]).cards[0].niveau).not.toBe("info");
  });

  it("lit les négations explicites", () => {
    const demands = documentDemands("CCTP", "cctp.pdf", { page: 7 },
      "Ne pas prévoir de robinets supplémentaires. Le titulaire devra prévoir une purge sans variante. Fourniture et pose de robinets non exclus du lot.");
    expect(run([], demands).cards.map(c => c.niveau)).toEqual(["info", "alerte", "alerte"]);
  });

  it("distingue les réseaux courts y compris sur un lien forcé", () => {
    const demand: Demand = { ...cctp, kind: "DPGF", title: "Tube EU DN25", quantity: 10, unit: "m" };
    const pipe = item("a", "Tube EP DN25");
    const wrong = run([pipe], [{ ...demand, targets: ["a"] }]).cards[0];
    expect(wrong.constat).toMatch(/EU.*EP/);
    expect(wrong.impactHtCentimes).toBeUndefined();
    expect(run([pipe], [demand]).cards[0].niveau).toBe("alerte");
    expect(run([pipe], [{ ...demand, treatment: "variant", title: "Tube EP DN32" }])
      .cards.some(c => c.titre.includes("Justificatif"))).toBe(true);
  });

  it("ne couvre pas plusieurs postes DPGF avec la même ligne ni ne cumule les écarts", () => {
    const demand: Demand = { ...cctp, kind: "DPGF", title: tube.title, quantity: 3, unit: "m" };
    const cases = [demand, { ...demand, source: "DPGF · 2e ligne" }];
    const { cards } = run([tube], cases);
    expect(cards.some(c => c.titre.includes("Répartition"))).toBe(true);
    expect(cards.some(c => c.impactHtCentimes != null)).toBe(false);
  });

  it("réserve l’exclusion au périmètre directement visé et laisse les prix séparés à contrôler", () => {
    const demands = documentDemands("CCTP", "cctp.pdf", { page: 6 },
      "Les vannes non incluses dans le prix du poste sont à chiffrer séparément au présent lot. " +
      "Les raccords ne sont pas compris au prix du poste et restent dus dans l’offre. " +
      "Les pompes ne sont pas comprises dans le présent lot. Les capteurs sont non inclus dans l’offre.");
    expect(demands.map(d => d.treatment)).toEqual([undefined, undefined, "excluded", "excluded"]);
    expect(run([], demands).cards.map(c => c.niveau)).toEqual(["controle", "controle", "info", "info"]);
  });

  it("réserve les exceptions aux prestations compatibles et distingue les motifs incertains", () => {
    const demand: Demand = { ...cctp, title: "Conduite acier DN32", treatment: "excluded" };
    const result = run([tube], [demand]);
    expect(result.cards[0]).toMatchObject({ niveau: "info", lignes: [] });
    expect(result.cards[0].ligne).toBeUndefined();
    expect(run([], [{ ...demand, treatment: "included", uncertain: true }]).cards[0].niveau).toBe("controle");
    const terms = documentDemands("CCTP", "cctp.pdf", { page: 6 },
      "Fourniture et pose de tubes non inclus dans le prix du poste. Les vannes ne sont pas comprises dans le prix.");
    expect(terms.map(d => d.treatment)).toEqual([undefined, undefined]);
    expect(run([], terms).cards.every(c => c.niveau === "controle")).toBe(true);
  });

  it.each([["Clapet type A DN25", "Clapet type B DN25"], ["Vanne M DN25", "Vanne F DN25"],
    ["Tube CHW-S DN25", "Tube CHW-R DN25"], ["Tube 20 cm", "Tube 20 mm"], ["Tube", "Tube acier DN25"]])(
    "ne valorise pas %s au prix de %s", (title, actual) => {
      const { cards } = run([item("a", actual)], [{ ...cctp, title, quantity: 10, unit: "m", targets: ["a"] }]);
      expect(cards[0].impactHtCentimes).toBeUndefined();
      if (title !== "Tube") expect(run([item("a", actual)], [{ ...cctp, title, targets: ["a"] }]).cards[0].niveau).toBe("controle");
    });

  it("extrait les exigences des pages et indique les variantes et exclusions sans les présenter comme des oublis", () => {
    const demands = documentDemands("CCTP", "cctp.pdf", { piece: "f", page: 4 },
      "Article 3.2 – Le titulaire devra prévoir un disconnecteur à clapets.\nHors lot : isolation des conduites.\nVariante : robinetterie en bronze.\nPage 4");
    expect(demands[0]).toMatchObject({ access: { piece: "f", page: 4 }, title: expect.stringContaining("disconnecteur") });
    expect(demands.map(d => d.treatment)).toEqual([undefined, "excluded", "variant"]);
    expect(run([], demands).cards.filter(c => c.niveau === "alerte")).toHaveLength(1);
    expect(documentDemands("Additif", "additif-3.txt", { piece: "add", page: 1 }, "Ajouter un purgeur en toiture.")[0].title).toContain("purgeur");
  });
});
