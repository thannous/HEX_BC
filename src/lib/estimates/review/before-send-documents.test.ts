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

  it("extrait les exigences des pages et indique les variantes et exclusions sans les présenter comme des oublis", () => {
    const demands = documentDemands("CCTP", "cctp.pdf", { piece: "f", page: 4 },
      "Article 3.2 – Le titulaire devra prévoir un disconnecteur à clapets.\nHors lot : isolation des conduites.\nVariante : robinetterie en bronze.\nPage 4");
    expect(demands[0]).toMatchObject({ access: { piece: "f", page: 4 }, title: expect.stringContaining("disconnecteur") });
    expect(demands.map(d => d.treatment)).toEqual([undefined, "excluded", "variant"]);
    expect(run([], demands).cards.filter(c => c.niveau === "alerte")).toHaveLength(1);
    expect(documentDemands("Additif", "additif-3.txt", { piece: "add", page: 1 }, "Ajouter un purgeur en toiture.")[0].title).toContain("purgeur");
  });
});
