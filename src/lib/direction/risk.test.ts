import { expect, it } from "vitest";

import { riskStateOf } from "./risk";

it.each([
  [null, [], "unknown"],
  [null, ["warning"], "unknown"],
  [null, ["critical"], "critical"],
  [0, [], "low"],
  [39, [], "low"],
  [39, ["info"], "review"],
  [40, [], "review"],
  [69, ["warning"], "review"],
  [70, [], "critical"],
  [10, ["info", "critical"], "critical"],
] as const)("reads a score of %s with alerts %j as %s", (score, alerts, state) => {
  expect(riskStateOf(score, alerts)).toBe(state);
});
