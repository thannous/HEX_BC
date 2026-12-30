import { expect, it } from "vitest";

import { cardResultSchema, readCardAnswer } from "./card-answer";
import type { CardPen } from "./card-request-server";

// What is kept of a card. Ways to count wrong metres: an existing pipe proposed, an unsure answer taken, an answer given to
// another pen, or a pen asked that no count tells of. Ways to announce what will not come: a network the plan denies to its pen,
// a wall held as a pipe, or one nobody can tell from a pen Claude knew nothing of; an existing pipe told as nothing at all.

const PENS: CardPen[] = [{ alias: "G01", id: "c:#c000c0|w:0.5|d:", networks: ["EF", "EU"] }, { alias: "G02", id: "oc:12R", networks: ["HW-S"] }, { alias: "G03", id: "c:#0000ff|w:1|d:", networks: ["EF"] }];
type Said = Partial<{ g: string; reponse: string; statut: string; sur: number }>;
const card = (...said: Said[]) => JSON.stringify({ convention: "une couleur par réseau",
  stylos: said.map((one) => ({ g: "G01", reponse: "EF", statut: "à poser", sur: 0.9, pourquoi: "légende bleue", ...one })) });
const read = (...said: Said[]) => readCardAnswer(card(...said), PENS);

it("names the pens it is sure of, holds what is not to lay, and leaves the others as questions", () => {
  const result = read({}, { g: "G02", reponse: "HW-S", statut: "existant" }, { g: "G03", reponse: "je ne sais pas" });
  expect(result).toEqual({ schema_version: 1, pens: [{ id: PENS[0].id, network: "EF" }], nothing_to_count: [], counts: { asked: 3, named: 1, held: 1, nothing_to_count: 0, unsure: 1 } });
  expect(cardResultSchema.parse(result)).toEqual(result);
});

it("keeps the pens that surely draw nothing to count by their id, and proposes nothing for them", () => {
  const result = read({ reponse: "autre", statut: "non dit" }, { g: "G02", reponse: "autre", sur: 0.6 });
  expect(result).toEqual({ schema_version: 1, pens: [], nothing_to_count: [PENS[0].id], counts: { asked: 3, named: 0, held: 0, nothing_to_count: 1, unsure: 2 } });
  expect(cardResultSchema.parse(result)).toEqual(result);
});

it.each<[string, Said, "named" | "held" | "nothing_to_count" | "unsure"]>([
  ["sure just enough", { sur: 0.85 }, "named"], ["sure at all", { sur: 1 }, "named"], ["said nothing of its status", { statut: "non dit" }, "named"],
  ["not sure enough", { sur: 0.84 }, "unsure"], ["sureness out of a hundred", { sur: 95 }, "unsure"], ["sureness below zero", { sur: -1 }, "unsure"],
  ["no pipe", { reponse: "autre", sur: 1 }, "nothing_to_count"], ["perhaps no pipe", { reponse: "autre", sur: 0.84 }, "unsure"], ["no pipe, sureness out of a hundred", { reponse: "autre", sur: 95 }, "unsure"], ["unknown", { reponse: "je ne sais pas", sur: 1 }, "unsure"],
  ["existing", { statut: "existant" }, "held"], ["to remove", { statut: "à déposer" }, "held"], ["another lot's", { statut: "hors lot" }, "held"],
  ["existing, and not sure", { statut: "existant", sur: 0.2, reponse: "je ne sais pas" }, "held"], ["a wall there already, or an existing pipe taken for nothing", { statut: "existant", reponse: "autre" }, "unsure"],
  ["nothing, yet another lot's", { statut: "hors lot", reponse: "autre", sur: 1 }, "unsure"], ["something new that is no pipe", { statut: "à poser", reponse: "autre" }, "nothing_to_count"],
  ["a network the plan denies to this pen", { reponse: "EP" }, "unsure"],
])("%s: %s", (_, said, kept) => {
  expect(read(said)?.counts).toEqual({ asked: 3, named: 0, held: 0, nothing_to_count: 0, unsure: 2, [kept]: kept === "unsure" ? 3 : 1 });
});

it("drops a pen that was not asked, and is not sure of one it was told nothing of or two things", () => {
  expect(read({ g: "G04" }, { g: "g01" })).toMatchObject({ pens: [], counts: { unsure: 3 } });
  expect(read({}, { reponse: "EU" })).toMatchObject({ pens: [], counts: { unsure: 3 } });
  expect(read({}, { reponse: "autre" })).toMatchObject({ pens: [], nothing_to_count: [], counts: { unsure: 3 } });
  expect(read({}, { statut: "existant" })).toMatchObject({ pens: [], counts: { held: 0, unsure: 3 } });
  expect(read({}, { sur: 0.95 })).toMatchObject({ pens: [{ id: PENS[0].id }], counts: { named: 1 } });
});

it.each([["no JSON", "Voici la fiche : {}"], ["cut", card({}).slice(0, -4)], ["another shape", "{\"stylos\":[]}"], ["a network that does not exist", card({ reponse: "EAU" })],
  ["more than asked", JSON.stringify({ ...JSON.parse(card({})), note: "x" })]])("keeps nothing of an answer it cannot read: %s", (_, text) => {
  expect(readCardAnswer(text, PENS)).toBeNull();
});
