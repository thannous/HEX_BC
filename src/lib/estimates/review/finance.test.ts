import { describe, expect, it } from "vitest";
import type { EstimateV3Breakdown } from "@/lib/estimates/engine-v3/types";
import type { EstimateSupplierComparison, EstimateSupplierComparisonAlternative } from "@/lib/estimates/supplier-comparison";
import { baskets } from "./baskets";
import { examineLines, reviewLines, type Item, type Line } from "./lines";
import { checkOffer, documentReview, type OfferFacts } from "./documents";

const money = (n: number) => n + " ct";
const tube = {
  id: "1", name: "Tube cuivre DN 20", unit: "m", key: "tube20", qty: 5, priced: true, status: "priced",
  parent: "a", kit: true, section: "Collecteur", supply: 10, pu: 9, cost: 50, gross: 45, net: 40, cadence: 1,
} as Line;

describe("revue des montants et des pièces", () => {
  it("compare les kits de même nom, repère la double facturation et garde le brut du kit", () => {
    const rows: Line[] = [tube, {...tube, id: "2", parent: "b", name: "Collier", key: "collier"}, {...tube, id:"3", kit:false}];
    const kit = examineLines(rows, { theme: "ensembles" }, money).cards.find(c => c.titre === "Collecteur" && c.ligne === "1");
    expect(kit?.constat).toContain("45 ct");
    expect(kit?.constat).toContain("hors kit");
    expect(kit?.constat).toContain("Collier");
  });

  it("compare les kits par titre normalisé, même si le filtre masque les autres kits", () => {
    const rows = [
      { ...tube, kitId: "a", kitTitle: "Départ ECS" },
      { ...tube, kitId: "b", kitTitle: "Départ EF", id: "2", name: "Robinet", key: "robinet" },
      { ...tube, kitId: "c", kitTitle: "DEPART-ECS", id: "3", name: "Collier", key: "collier" },
      { ...tube, kitId: "c", kitTitle: "DEPART-ECS", id: "4", name: "Autre libellé du tube" },
      { ...tube, kitId: "d", kitTitle: "Départ ECS", id: "5", name: "Collier", key: "collier" },
      { ...tube, kitId: "d", kitTitle: "Départ ECS", id: "6", name: "Bouchon", key: "bouchon" },
    ];
    const { cards } = examineLines(rows, { theme: "ensembles", recherche: "cuivre" }, money);
    expect(cards[0]).toMatchObject({ ligne: "1", titre: "Départ ECS", niveau: "controle",
      constat: "1 composant(s) · avant remise 45 ct\nPrésent dans un kit de même nom uniquement · Collier, Bouchon" });
  });

  it("ne classe comme pertes que les déboursés supérieurs aux montants nets", () => {
    const rows: Line[] = [tube, {...tube, id: "2", net: 0, stale: true}, {...tube, id:"3", priced:false, status:"not_priced", net:null}];
    const { cards } = examineLines(rows, { theme: "risques" }, money);
    expect(cards.slice(0, 3).map(c => c.ligne)).toEqual(["2", "1", "3"]);
    expect(cards[0].constat).toContain("50 ct");
    expect(cards[1].constat).toContain("10 ct");
    expect(cards[2].constat).toContain("non chiffrable");
    expect(cards.some(c => c.constat.includes("Tarif à revoir"))).toBe(true);
  });

  it("suit la ventilation par ligne et ne divise pas des heures arrondies pour retrouver une cadence", () => {
    const item = { item_type: "line", id:"1", title:"Tube", product_id: "article", selected_supplier_price_id: "offre-1",
      quantity: 3, h_mo_atelier_per_unit: 0.1, h_mo_chantier_per_unit: 0.4, h_mo_per_unit: 0.9 } as Item;
    const result = { id:"1", pricing_status:"priced", labor_split:true, h_mo_atelier:"0.300", h_mo_chantier:"1.200", h_mo:"2.700" };
    const lines = reviewLines([item, {...item, id:"2", title:"Cuivre", selected_supplier_price_id:"offre-2"}],
      {lines:[result, {...result, id:"2", labor_split:false}]} as unknown as EstimateV3Breakdown);
    expect(lines[0].key).toBe(lines[1].key);
    expect(lines.map(l => l.supplierPriceId)).toEqual(["offre-1", "offre-2"]);
    expect(lines.map(l => [l.cadence,l.hours])).toEqual([[0.5,"1.500"],[0.9,"2.700"]]);
    const compare = examineLines(lines, {theme:"pose", ligne:"1"}, money, new Map([[lines[0].key, [0.6]]]));
    expect(compare.cards[0].constat).toContain("1 en référence");
    expect(compare.cards[0].niveau).toBe("controle");
  });

  const cctp = {id:"c", prescription:"Tube DN 25 imposé", expectedService:"Tube cuivre", validity:"current", treatment:"priced"};
  it("confronte les dimensions, clauses et lignes sans les modifier", () => {
    const review = documentReview([tube],"Tube à la charge du client", [cctp], {theme:"contradictions"}, money);
    expect(review.cards[0]).toMatchObject({ exigence:"c", ligne:"1", niveau:"controle" });
    expect(review.cards[0].constat).toContain("Dimension différente");
    expect(review.cards[0].constat).toContain("charge du client");
    const result = documentReview([tube],"Tube à la charge du client", [cctp], {theme:"decision", decision:"Tube fourni par nos soins"}, money);
    expect(result.cards).toHaveLength(3);
    expect(result.cards.every(c => c.proposition?.startsWith("Tube fourni par nos soins"))).toBe(true);
    expect(result.cards.some(c => c.constat.includes("40 ct"))).toBe(true);
  });

  it("garde la première précision et privilégie le conflit de dimension sur la ligne hors lot", () => {
    const rows: Line[] = [
      { ...tube, name: "Tube DN 25", status: "out_of_scope" },
      { ...tube, id: "2" },
      { ...tube, id: "3", name: "Tube DN 32" },
    ];
    const { cards } = documentReview(rows, "Tube exclu;Tube en option", [cctp], { theme: "contradictions" }, money);
    expect(cards[0].ligne).toBe("2");
    expect(cards[0].constat).toContain("Ligne hors lot ou non chiffrée · Tube DN 25");
    expect(cards[0].constat).toContain("Précision à confronter · Tube exclu");
  });

  const facts: OfferFacts = {totalCents:152030, currency:"EUR", version:3, date:"2026-01-01", client:"Atelier fictif", clauses:"Hors raccordement", labels:["Tube","Tube"]};
  it("distingue sous-total et total final, signale les pages internes et les occurrences manquantes", () => {
    const warnings = checkOffer(facts, {name:"offre.pdf", pages:["Atelier fictif V3 01/01/2026\nTube\nSous-total HT 1 520,30 €", "Prix d’achat"], limited:false});
    expect(warnings.map(c => c.titre)).toEqual(["Total HT à contrôler","Donnée interne possible","Libellés à rapprocher","Précision absente ou différente"]);
  });
  it("relit le pied de DPGF même partiel et détecte un changement de quantité à total inchangé", () => {
    const warnings = checkOffer({...facts, rows:[{id:"l",label:"Tube",quantity:2,pu:100,gross:200}]},
      {name:"DPGF.xlsx", pages:["Tube Tube Hors raccordement\nTotal HT net — Total partiel : 4 postes à préciser 1520.30"], limited:false,
        rows:[{label:"Tube",quantity:1,pu:200,gross:200,position:"Feuille 1 · ligne 3"}]});
    expect(warnings[0].niveau).toBe("info");
    expect(warnings[1]).toMatchObject({ligne:"l", niveau:"alerte"});
    expect(warnings).toHaveLength(2);
  });
});

function price(supplier: string, cents: number, patch: Partial<EstimateSupplierComparisonAlternative> = {}): EstimateSupplierComparisonAlternative {
  return { kind:"best_price", supplier_price_id:supplier+"1", supplier_id:supplier, supplier_name:supplier, unit:"m",
    product_designation:tube.name, currency:"EUR", is_selected:false, supplier_reference:null, catalogue_url:null, updated_at:null,
    is_stale:false, unit_price_cents:cents, adjusted_unit_price_cents:cents, ...patch };
}
function offers(item_id: string, ...alternatives: EstimateSupplierComparisonAlternative[]): EstimateSupplierComparison {
  return {item_id, alternatives, coverage_status:"covered", risk_flags:[], selected_supplier_price_id:null, best_supplier_price_id:null, selected_alternative:null};
}

describe("achats livrés", () => {
  it("écarte prix périmés, mauvais diamètre, monnaie étrangère, minima et fournisseurs indisponibles", () => {
    const comparison = offers("1", price("A",1,{valid_to:"2000-01-01"}),price("B",2,{product_designation:"Tube cuivre DN 40"}),
      price("C",3,{currency:"USD"}),price("D",4,{min_quantity:10}),price("E",5));
    const { cards } = baskets([tube], [comparison], {theme:"achats",conditions:[{fournisseur:"E",portCentimes:0,indisponible:true}]}, "EUR", money);
    expect(cards.at(-1)?.niveau).toBe("alerte");
    expect(cards.at(-1)?.constat).toContain("Hors panier");
    expect(cards.at(-1)?.constat).toContain("dimensions incompatibles");
    expect(cards.at(-1)?.constat).toContain("Minimum");
  });

  it("arrondit les barres et calcule une seule remise et un seul port par fournisseur", () => {
    const pack = price("A",34,{unit:"barre",estimate_unit_code:"m",estimate_units_per_purchase_unit:3,purchase_rounding:"ceil",adjusted_purchase_unit_price_cents:101});
    const result = baskets([tube,{...tube,id:"2"}],[offers("1",pack),offers("2",pack)],
      {theme:"achats",conditions:[{fournisseur:"A",portCentimes:100,remiseBp:1000,francoCentimes:400}]}, "EUR", money);
    expect(result.cards[0].constat).toContain("464 ct");
    expect(result.cards[4].constat).toContain("2 barre");
  });
  it("compare trois stratégies et ne promet pas un prix livré quand le port est inconnu", () => {
    const rows: Line[] = [tube,{...tube,id:"2"}];
    const cmp = [offers("1",price("A",10),price("B",20)),offers("2",price("A",25),price("B",5))];
    const { cards, notes } = baskets(rows,cmp,{theme:"achats"},"EUR",money);
    expect(notes.join(" ")).toContain("indicative");
    expect(cards[0].constat).toContain("75 ct");
    expect(cards[1].constat).toContain("125 ct");
    expect(cards[2].titre).toContain("Compromis");
    const delivered = baskets(rows,cmp,{theme:"achats", conditions:[{fournisseur:"B",portCentimes:100,francoCentimes:120},{fournisseur:"A",portCentimes:90}]},"EUR",money);
    expect(delivered.cards[0].constat).toContain("125 ct");
  });
});

it.each([["USD","$1,520.30"],["GBP","£1,520.30"],["EUR","1 520,30 €"]] as const)(
  "compare le HT en centimes en %s, dans le PDF et les cellules numériques du DPGF", (currency, formatted) => {
    const facts = {totalCents:152030,currency,version:1,date:"",client:null,clauses:"",labels:[]};
    for (const [name, value] of [["devis.pdf",formatted],["devis.xlsx","1520.30"]]) {
      const reading = (total: string) => checkOffer(facts,{name,pages:["V1\nTotal HT " + total],limited:false});
      expect(reading(value).map(c=>c.niveau)).toEqual(["info"]);
      expect(reading(value.replace("30","31"))[0].titre).toBe("Total HT à contrôler");
    }
  }
);

it("signale un symbole de devise différent placé après le total du PDF", () => {
  const facts = {totalCents:1000,currency:"USD" as const,version:1,date:"",client:null,clauses:"",labels:[]};
  expect(checkOffer(facts,{name:"offre.pdf",pages:["V1\nTotal HT 10.00 €"],limited:false})[0].titre).toBe("Devise du total différente");
});
