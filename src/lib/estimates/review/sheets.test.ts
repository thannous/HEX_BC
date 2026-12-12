import { expect, it } from "vitest";
import type { PlanTracesPageView } from "@/lib/takeoff/plan-traces/api-contracts";
import type { StoredVerticalRegister } from "@/lib/takeoff/vertical-register";
import { agentQuery, reviewQuery } from "./contract";
import { compareSheets, detailByPage, routes, type Reading } from "./sheets";

const lower: Reading = {label:"Tube DN 25", itemId:"tube", sheet:"R-1", key:"a", page:1, quantity:4, unit:"m", evidence:"coupe A"};
const upper = {...lower, key:"b", sheet:"R+1"};
it("compare les multiplicités, reconnaît le signe du niveau et n'assimile pas une mesure inconnue à zéro", () => {
  const compared = compareSheets([lower, lower, upper, {...upper, quantity:null}], "R+1");
  expect(compared.notes[0]).toContain("R+1");
  expect(compared.cards[1].constat).toContain("? + 4 m → R-1 · 4 + 4 m");
  expect(compared.cards[1].plan).toBe("a");
  expect(compareSheets([lower,upper],"R").notes[0]).toContain("Plusieurs");
  expect(compareSheets([lower,upper]).cards[0].niveau).toBe("info");
  expect(compareSheets([lower,{...upper, unit:"u"}]).cards).toHaveLength(3);
});

it("compare trois feuilles en conservant les répétitions sans valider deux inconnues", () => {
  const third = { ...upper, key: "c", sheet: "R+2" };
  const rows = [lower, { ...lower, quantity: 3 }, { ...upper, quantity: 3 }, upper, third];
  const { cards } = compareSheets(rows);
  expect(cards.map(card => card.niveau)).toEqual(["info", "controle", "controle"]);
  expect(cards[2].constat).toContain("3 + 4 m → R+2 · 4 m");
  expect(compareSheets([{ ...lower, quantity: null }, { ...upper, quantity: null }]).cards[0].niveau).toBe("controle");
});

it("signale les ruptures entre niveaux et les doublons par page sans cumuler les vues", () => {
  const register = {shafts:[], levels:["a","b","c","d"].map((id, rank) => ({id, rank, level:id, building:"Est"})),
    verticals:[{id:"V",nature:"EU",number:"1",runs:[["a","b"],["c","d"]].map(([bottom,top], position) =>
      ({id:bottom, position, bottom_level_id:bottom, top_level_id:top, typed_height_m:3, extra_length_m:0}))}]} as unknown as StoredVerticalRegister;
  const {cards} = routes([lower,lower,upper],register);
  expect(cards[1].constat).toContain("Jonction");
  expect(cards[1].niveau).toBe("alerte");
  expect(cards[2].constat).toContain("R-1 ↔ R+1");
  expect(cards[4].constat).toContain("doublon");
  expect(cards[5].niveau).toBe("info");
});

const a = {x:0,y:0}, b = {x:0.5,y:0}, c = {x:0.5,y:0.5}, d = {x:1,y:0};
function trace(points: typeof a[], metres?: number) {
  return {kind:"length", itemId:"tube", points, value:metres
    ? {measure:"length", metres, scale:{usable:true,denominator:50,provenance:{kind:"hand"}}}
    : {measure:"length", refused:"Sans échelle"}};
}
function page(...traces: ReturnType<typeof trace>[]) {
  return {page:2, revision:1, size:{width:100, height:50}, traces} as unknown as PlanTracesPageView;
}
const rule = {theme:"detail", entraxe:2, barre:3, heuresParUnite:0.5, calorifuge:true} as const;
it("calcule le sous-détail par tracé étalonné et expose ses hypothèses", () => {
  const [detail] = detailByPage(page(trace([a,b,c],5),trace([b,d],2),trace([a,c])), {tube:"Tube DN 25"}, "A","Coupe",rule);
  expect(detail.constat).toContain("sans valeur");
  for (const text of ["Tube · 7 m","Barres de 3 m · 3","Coudes possibles · 1","Tés possibles · 1","Supports · 6","Calorifuge · 7","Pose tube · 3,5 h"]) {
    expect(detail.proposition).toContain(text);
  }
  expect(detail.page).toBe(2);
});
it("n'invente aucun raccord pour un chemin de câble et aucune longueur sans échelle", () => {
  expect(detailByPage(page(trace([a,b,c],5)), {tube:"Chemin de câble"},"A","Est",rule)[0].proposition).not.toContain("Coudes");
  expect(detailByPage(page(trace([a,b,c])), {tube:"Tube"},"A","Est",rule)[0].proposition).toBeUndefined();
});
it("réserve les mesures manuelles à la revue du membre", () => {
  expect(reviewQuery.safeParse(rule).success).toBe(true);
  expect(agentQuery.safeParse({theme:"detail"}).success).toBe(false);
  expect(agentQuery.safeParse({theme:"pose",barre:3}).success).toBe(false);
  expect(reviewQuery.safeParse({...rule, entraxe:0}).success).toBe(false);
});
