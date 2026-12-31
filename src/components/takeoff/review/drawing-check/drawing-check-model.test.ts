import { describe, expect, it } from "vitest";

import { drawingCheckViewSchema, type DrawingDoubtView } from "@/lib/takeoff/sheet-look/check-contracts";
import { SHEET_LOOK_FAILURES } from "@/lib/takeoff/sheet-look/contracts";
import { CHECK_OBJECTS } from "@/lib/takeoff/sheet-look/reader";
import { failureText } from "../../sheet-look/look-price";
import { coverageText, doubtKey, doubtText, leftText, lineText, standing, strokesAt, wayOut } from "./drawing-check-model";
import { across, check, doubt, found, invented, lineId } from "./drawing-check.test-utils";

// What the check of a drawing says, on invented lines. Ways it could mislead: a figure for lengths that overlap, « compté » for lines
// nobody took, « rien à signaler » for a sheet seen in part, a doubt lit elsewhere than on its strokes, or taken for the whole of its line.

const page = invented(1, [{ id: lineId(1), network: "EU", segments: [across(100), across(200, 100, 200)] }, { id: lineId(2), network: "EF", segments: [across(300)] }, { id: lineId(3), network: null, segments: [across(400)] }]);
const lines = (...metres: Array<number | null>) => metres.map((length, index) => ({ id: lineId(index + 1), metres: length, strokes: [0] }));
const said = (one: DrawingDoubtView) => doubtText(page, one);
const plain = (text: string) => text.replaceAll("\u00a0", " ");

describe("the check of a drawing, in words", () => {
  it("asks one question by kind, with the share of the line in doubt, or that it is the whole of it", () => {
    expect(said(doubt("not_pipe", { seen: ["cadre"] }))).toEqual({ question: "Est-ce du tuyau ?", sentence: "12,4\u00a0m sur les 20\u00a0m mesurés de la ligne EU ressemblent à des cadres d'étiquettes." });
    expect(said(doubt("other_network", { network: "ECS", lines: lines(null, 15).slice(1) }))).toEqual({ question: "Est-ce le bon réseau ?", sentence: "15\u00a0m sur les 20\u00a0m mesurés de la ligne EF semblent être en ECS." });
    expect(plain(said(doubt("other_network", { network: "ECS", lines: lines(19.96) })).sentence)).toBe("Toute la ligne EU, 20 m, semble être en ECS.");
    expect(said(doubt("repeated"))).toEqual({ question: "En double ?", sentence: "Des traits mesurés en EU se longent de très près : à vérifier." });
  });

  it("sums the lines of a legend or a diagram, and agrees with what it counts", () => {
    expect(plain(said(doubt("not_pipe", { seen: ["légende"], lines: lines(1.2, 1.2, 1.2) })).sentence)).toBe("3,6 m mesurés en EU et EF semblent faire partie de la légende.");
    expect(plain(said(doubt("not_pipe", { seen: ["schéma"], lines: lines(1.4) })).sentence)).toBe("1,4 m sur les 20 m mesurés de la ligne EU semble faire partie d'un schéma.");
    expect(plain(said(doubt("not_pipe", { seen: ["trait de rappel", "axe ou coupe"], lines: lines(1.96) })).sentence)).toBe("2 m sur les 20 m mesurés de la ligne EU ressemblent à des traits de rappel ou à des axes ou des coupes.");
  });

  it("still makes a sentence without a network, an object or its line", () => {
    expect(plain(said(doubt("other_network", { lines: [{ id: lineId(3), metres: 4, strokes: [0] }] })).sentence)).toBe("4 m sur les 20 m mesurés de la ligne semblent être d'un autre réseau.");
    expect(plain(said(doubt("not_pipe", { lines: [{ id: lineId(9), metres: 1, strokes: [0] }] })).sentence)).toBe("1 m mesuré ne semble pas être du tuyau.");
    expect(said(doubt("repeated", { lines: [{ id: lineId(3), metres: null, strokes: [0] }] })).sentence).toBe("Des traits mesurés se longent de très près : à vérifier.");
  });

  it("gives no figure for strokes that repeat each other, and names every object", () => {
    expect(said(doubt("repeated", { lines: lines(null, null) })).sentence).not.toMatch(/\d/);
    for (const seen of CHECK_OBJECTS) expect(said(doubt("not_pipe", { seen: [seen] })).sentence).not.toMatch(/undefined|pas être/);
  });

  it("names the line each button opens", () => {
    expect(lines(8.25, 0.96).map((line) => plain(lineText(page, line)))).toEqual(["Ouvrir la ligne EU, 8,3 m", "Ouvrir la ligne EF, 1 m"]);
    expect(lineText(page, { id: lineId(3), metres: null, strokes: [0] })).toBe("Ouvrir la ligne");
  });

  it("says what the listed doubts leave out", () => {
    const left = (...asked: Parameters<typeof found>) => leftText(found(...asked)).map(plain);
    expect(left()).toEqual(["Aucun doute sur ce que Claude a pu juger."]);
    expect(left([doubt("repeated")])).toEqual([]);
    expect(left([], { others: { count: 1, metres: 0.4 } })).toEqual(["Aucun doute d'au moins 1 m.", "1 doute non listé, moins de 1 m."]);
    expect(left([doubt("repeated")], { changed: 1, waiting: 2, others: { count: 3, metres: 2.6 } })).toEqual([
      "1 doute n'est plus affiché : des lignes ont changé ou ont été acceptées depuis.", "2 autres doutes attendent : ce métré en montre déjà 10, plus longs.", "3 autres doutes non listés, environ 3 m en tout."]);
    // « Aucun doute » would be false.
    expect(left([], { waiting: 1 })).toEqual(["1 doute attend : ce métré en montre déjà 10, plus longs."]);
    expect(left([], { changed: 2 })).toEqual(["2 doutes ne sont plus affichés : des lignes ont changé ou ont été acceptées depuis."]);
    expect(left([], { tooMany: true, others: { count: 1, metres: 1234.4 } })).toEqual(["Un seul doute porte sur plus de la moitié du tracé, environ 1 234 m. Vérifiez d'abord les réseaux et l'échelle de cette feuille."]);
    expect(left([], { tooMany: true, others: { count: 7, metres: 52.3 } })).toEqual(["Trop de doutes pour les lister : 7, environ 52 m en tout. Vérifiez d'abord les réseaux et l'échelle de cette feuille."]);
  });

  it("says what was looked at and what was not, and warns only when Claude is not sure of most of it", () => {
    const seen = (shown: number, asked: number, unsure: number) => { const { isUnsure, text } = coverageText(found([], { lengths: { shown, asked, unsure } })); return [isUnsure, plain(text)]; };
    expect(seen(80, 80, 0)).toEqual([false, "Claude a contrôlé les 80 m d'eau et de gaz qu'il a vus."]);
    // Most of a well sized sheet is never asked about: paying again would not change it.
    expect(seen(80, 10.26, 5.1)).toEqual([false, "Claude a contrôlé 10,3 m sans diamètre, sur les 80 m d'eau et de gaz qu'il a vus. Le reste n'est pas contrôlé. Sans avis sûr : 5,1 m."]);
    expect(seen(80, 80, 40.1)[0]).toBe(true);
  });

  it("says once how a right doubt and a wrong one are settled, and where a network is changed when one is in doubt", () => {
    for (const text of [wayOut([doubt("repeated")], false), wayOut([doubt("other_network")], true)]) expect(text).toBe("Doute juste : corrigez la quantité, ou excluez la ligne s'il n'en reste rien. Doute faux : incluez puis acceptez la ligne, il disparaît.");
    // Its other lines keep a doubt about several.
    expect(wayOut([doubt("not_pipe", { seen: ["légende"], lines: [1, 2].map((n) => ({ id: lineId(n), metres: 1.2, strokes: [0] })) })], false)).toMatch(/Doute faux : incluez puis acceptez chacune de ses lignes, il disparaît\.$/);
    expect(wayOut([doubt("repeated"), doubt("other_network")], false)).toContain("rien. Mauvais réseau sur toute la ligne : incluez-la, puis renommez-la dans la revue complète. Doute faux");
  });

  it("says in a word where a checked sheet stands", () => {
    const two = [doubt("repeated"), doubt("not_pipe")];
    expect([check(1, { found: found(two) }), check(1, { found: found(two.slice(1)) }), check(1, { state: "sent", found: found(two) }), check(1, { found: found([], { waiting: 1 }) }), check(1, { found: found([], { tooMany: true }) }),
      check(1, { state: "failed" }), check(1, { found: found([], { others: { count: 2, metres: 1 } }) })].map(standing)).toEqual(["2 doutes", "1 doute", "en cours", "à voir", "à voir", "échoué", "fait"]);
  });

  it("says why a check brought nothing, with its cost when it is known", () => {
    expect(failureText(check(1, { state: "failed", failure: "INVALID", costEuroCents: 38 }))).toBe(SHEET_LOOK_FAILURES.INVALID.replace(/\.$/, " (0,38\u00a0€)."));
    expect(failureText(check(1, { state: "failed", failure: "BUSY", costEuroCents: 0 }))).toBe(SHEET_LOOK_FAILURES.BUSY);
  });

  it("never says « compté » nor « rien à signaler »", () => {
    const all = [...CHECK_OBJECTS.map((seen) => doubt("not_pipe", { seen: [seen] })), doubt("repeated"), doubt("other_network", { network: "GAZ" })].flatMap((one) => Object.values(said(one)))
      .concat([found(), found([], { changed: 1, waiting: 1, others: { count: 2, metres: 2 } }), found([], { tooMany: true })].flatMap((one) => [...leftText(one), coverageText(one).text]), wayOut([doubt("other_network")], false));
    for (const text of all) expect(text).not.toMatch(/compté|rien à signaler|—|–/i);
  });
});

describe("the strokes of a doubt", () => {
  it("are its lines' own, at the scale they were measured at", () => {
    const one = doubt("not_pipe", { lines: [{ id: lineId(1), metres: 1, strokes: [1] }, { id: lineId(2), metres: 9, strokes: [0] }] });
    expect(strokesAt(page, one).map(Math.round)).toEqual([10_000, 40_000, 20_000, 40_000, 10_000, 60_000, 90_000, 60_000]);
  });

  it("are where the plan shows them, in a part of the sheet drawn at another scale", () => {
    const enlarged = invented(1, [{ id: lineId(1), network: "EU", segments: [across(100).map((value) => value / 2.5)] }], 20);
    expect(strokesAt(enlarged, doubt("not_pipe")).map(Math.round)).toEqual([10_000, 20_000, 90_000, 20_000]);
  });

  it("leave out what the sheet does not hold", () => {
    expect(strokesAt(page, doubt("not_pipe", { lines: [{ id: lineId(9), metres: 1, strokes: [0] }, { id: lineId(2), metres: 1, strokes: [4] }] }))).toEqual([]);
  });

  it("make it the same doubt when it is read again, unlike another of the same line", () => {
    expect(doubtKey(structuredClone(doubt("repeated")))).toBe(doubtKey(doubt("repeated")));
    expect(new Set([doubt("repeated"), doubt("not_pipe"), doubt("repeated", { lines: [{ id: lineId(1), metres: null, strokes: [1] }] })].map(doubtKey)).size).toBe(3);
  });
});

it("reads the invented checks as the server's", () => {
  expect(() => drawingCheckViewSchema.parse(check(1, { found: found([doubt("repeated"), doubt("not_pipe", { seen: ["cadre"] })]) }))).not.toThrow();
});
