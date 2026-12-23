import { expect, it } from "vitest";

import { tilePicture } from "./grid";
import { OBJECT_KIND_KEY, OBJECT_KINDS } from "./kinds";
import { bookParts, tileParts, zoneCodes, type BookKind } from "./prompt";
import { ORGAN_CODES } from "@/lib/takeoff/bench/keys";

// What the model reads. Ways to pay too much or to mislead it:
// - the constant part changes from one zone to the next, or comes after the zone: the provider keeps nothing of it;
// - a kind the person turned off is still named; an example loses its sentence or its kind;
// - two zones carry the same code, or one easy to misread.

const kind = (key: string, examples: BookKind["examples"] = []): BookKind => ({ key, label: key.toUpperCase(), counts: "un par objet.", excludes: "le reste", examples });
const example = (sentence: string) => ({ sentence, data: "cGl4ZWxz", width: 400, height: 300 });
const picture = (tile: number) => tilePicture({ frame: [tile * 0.1, 0, (tile + 1) * 0.1, 0.1], denominator: 50 }, { width: 3_370, height: 2_384 });

it("puts the rules and the book first, the same for every zone, and ends them once", () => {
  const kinds = [kind("wc", [example("deux ronds."), example("un ovale")]), kind("vanne")];
  const book = bookParts(kinds);
  const requests = [0, 1, 2].map((tile) => [...bookParts(kinds), ...tileParts(picture(tile), "em9uZQ==")]);
  for (const parts of requests) expect(parts.slice(0, book.length)).toEqual(book);
  expect(book.map((part) => part.type)).toEqual(["text", "text", "text", "image", "text", "image", "text"]);
  expect(book.map((part) => part.type === "text" && part.endOfPrefix === true)).toEqual([...Array.from({ length: 6 }, () => false), true]);
  const texts = book.flatMap((part) => (part.type === "text" ? [part.text] : []));
  expect(texts[0]).toContain("\nwc · WC. On compte : un par objet. On ne compte pas : le reste.\nvanne · VANNE.");
  expect(texts.slice(2, 4)).toEqual(["Exemple, wc : deux ronds.", "Exemple, wc : un ovale."]);
  expect(requests[0].at(-1)).toEqual({ type: "image", data: "em9uZQ==", width: picture(0).width, height: picture(0).height });
  expect(requests[0].at(-2)).toMatchObject({ text: expect.stringContaining("Cadre rose de (314, 314) à (") });
});

it("does not announce examples when the book has none", () => {
  expect(bookParts([{ ...kind("wc"), excludes: " " }]).map((part) => part.type === "text" && part.text)).toEqual([
    expect.stringMatching(/\nwc · WC\. On compte : un par objet\.$/), expect.stringContaining("Fin du carnet.")]);
});

it("gives every zone of a reading its own code, and another reading other codes", () => {
  const codes = zoneCodes("sheet-a", 96);
  expect(new Set(codes).size).toBe(96);
  for (const code of codes) expect(code).toMatch(/^[ACDEFHJKLMNPRTUVWXY3479]{4}$/);
  expect(zoneCodes("sheet-a", 96)).toEqual(codes);
  expect(zoneCodes("sheet-b", 96)).not.toEqual(codes);
});

it("starts a book from known kinds, linked to organs the items use, the small valves left off", () => {
  expect(new Set(OBJECT_KINDS.map(({ key }) => key)).size).toBe(OBJECT_KINDS.length);
  for (const { key, organs } of OBJECT_KINDS) {
    expect(key).toMatch(OBJECT_KIND_KEY);
    for (const organ of organs) expect(ORGAN_CODES).toContain(organ);
  }
  expect(OBJECT_KINDS.filter(({ enabled }) => !enabled).map(({ key, organs }) => [key, organs])).toEqual([["petit-robinet-arret", []]]);
});
