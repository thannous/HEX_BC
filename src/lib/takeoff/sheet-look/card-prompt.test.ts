import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { PIPE_NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import { CARD_ANSWER_SCHEMA, CARD_BRIEF, cardAnswerSchema } from "./card-prompt";
import { SHEET_CARD } from "./reader";

// What every sheet is asked with. Ways to pay for a wrong card: a network the brief forgets, an answer the provider refuses
// to shape, a word changed under the version of another one.

it("explains every network it accepts", () => {
  const listed = [...CARD_BRIEF.matchAll(/^- ([A-Z][A-Z-]*(?:, [A-Z][A-Z-]*)*) : /gm)].flatMap(([, codes]) => codes.split(", "));
  expect(PIPE_NETWORK_CODES.filter((code) => !listed.includes(code))).toEqual([]);
});

it("gives the shape as the provider takes it: closed objects, nothing it refuses", () => {
  const json = JSON.stringify(CARD_ANSWER_SCHEMA);
  expect(json).not.toMatch(/\$schema|minimum|maximum|minLength|maxLength|oneOf|anyOf|nullable|pattern/);
  expect(json.match(/"type":"object"/g)).toHaveLength(2);
  expect(json.match(/"additionalProperties":false/g)).toHaveLength(2);
  expect(CARD_ANSWER_SCHEMA).toMatchObject({ required: ["convention", "stylos"], properties: { stylos: { items: { required: ["g", "reponse", "statut", "sur", "pourquoi"] } } } });
  expect(cardAnswerSchema.safeParse({ convention: "", stylos: [] }).success).toBe(true);
});

it("changes its version with its words", () => {
  const words = createHash("sha256").update(CARD_BRIEF).update(JSON.stringify(CARD_ANSWER_SCHEMA)).digest("hex").slice(0, 16);
  expect([SHEET_CARD.promptVersion, words]).toEqual(["card-2", "7ecfc1ac876570bd"]);
});
