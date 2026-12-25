import { expect, it } from "vitest";

import { drawingCheckRequestSchema, drawingCheckViewSchema } from "./check-contracts";

const id = "11111111-1111-4111-8111-111111111111";

it("asks the price of one page of a reading, or its check for what was shown", () => {
  const launch = { action: "launch", vectorPageId: id, intentKey: id, expectedConnectionId: id, ceilingEuroCents: 80, lastCheckId: id };
  const accepts = (value: unknown) => drawingCheckRequestSchema.safeParse(value).success;
  expect([accepts({ action: "preview", vectorPageId: id }), accepts(launch), accepts({ ...launch, lastCheckId: null })]).toEqual([true, true, true]);
  // Neither the plan, the sheet nor its lines are said by the screen: the server reads them.
  for (const wrong of [{ action: "preview" }, { action: "preview", vectorPageId: id, page: 1 }, { ...launch, planFileId: id }, { ...launch, lines: [id] }, { ...launch, expectedConnectionId: null },
    { ...launch, ceilingEuroCents: 0 }, { ...launch, ceilingEuroCents: 1e15 }, { ...launch, ceilingEuroCents: 80.5 }, { ...launch, lastCheckId: undefined }, { ...launch, lastCheckId: true }, { ...launch, intentKey: "1" }]) {
    expect(accepts(wrong), JSON.stringify(wrong)).toBe(false);
  }
});

it("tells a doubt with the strokes to light, and nothing of how it is kept", () => {
  const doubt = { kind: "repeated", lines: [{ id, metres: null, strokes: [0, 4] }] };
  const view = { id, vectorPageId: id, state: "done", failure: null, costEuroCents: 42, lastCheckId: id, found: { doubts: [doubt], tooMany: false, changed: 0, waiting: 0, others: { count: 0, metres: 0 }, lengths: { shown: 12, asked: 4, unsure: 0 } } };
  const accepts = (one: unknown) => drawingCheckViewSchema.safeParse({ ...view, found: { ...view.found, doubts: [one] } }).success;
  expect([accepts(doubt), drawingCheckViewSchema.safeParse({ ...view, found: null }).success]).toEqual([true, true]);
  for (const wrong of [{ ...doubt, lines: [] }, { ...doubt, lines: [{ id, metres: 1, strokes: [] }] }, { ...doubt, lines: [{ ...doubt.lines[0], print: "a".repeat(64) }] }, { ...doubt, kind: "hatching" }, { ...doubt, network: "GAINE" }]) {
    expect(accepts(wrong), JSON.stringify(wrong)).toBe(false);
  }
});
