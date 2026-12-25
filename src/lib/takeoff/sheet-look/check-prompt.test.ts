import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { PIPE_NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import { CHECK_ANSWER_SCHEMA, CHECK_BRIEF, checkAnswerSchema } from "./check-prompt";
import { DRAWING_CHECK } from "./reader";

// What every drawing is checked with. Ways to pay for doubts that are lost: a word the answer may say and the brief does not
// explain, a shape the provider refuses, a word changed under the version of another one.

it("explains every answer it accepts", () => {
  const words = checkAnswerSchema.shape.avis.element.shape.reponse.options.filter((word) => !PIPE_NETWORK_CODES.some((code) => code === word));
  expect(words.filter((word) => !new RegExp(`^(?:- )?\`${word}\` : `, "m").test(CHECK_BRIEF))).toEqual([]);
  const codes = [...CHECK_BRIEF.matchAll(/^- ([A-Z][A-Z-]*(?:, [A-Z][A-Z-]*)*) : /gm)].flatMap(([, listed]) => listed.split(", "));
  expect(PIPE_NETWORK_CODES.filter((code) => !codes.includes(code))).toEqual([]);
});

it("gives the shape as the provider takes it: closed objects, nothing it refuses", () => {
  const json = JSON.stringify(CHECK_ANSWER_SCHEMA);
  expect(json).not.toMatch(/\$schema|minimum|maximum|minLength|maxLength|oneOf|anyOf|nullable|pattern/);
  expect(json.match(/"type":"object"/g)).toHaveLength(2);
  expect(json.match(/"additionalProperties":false/g)).toHaveLength(2);
  expect(CHECK_ANSWER_SCHEMA).toMatchObject({ required: ["convention", "avis"], properties: { avis: { items: { required: ["n", "reponse", "sur", "pourquoi"] } } } });
});

it("changes its version with its words", () => {
  const words = createHash("sha256").update(CHECK_BRIEF).update(JSON.stringify(CHECK_ANSWER_SCHEMA)).digest("hex").slice(0, 16);
  expect([DRAWING_CHECK.promptVersion, words]).toEqual(["check-2", "572bb74d5194d912"]);
});
