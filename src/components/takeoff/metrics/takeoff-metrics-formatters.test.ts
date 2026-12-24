import { expect, it } from "vitest";

import { formatDurationMs } from "./takeoff-metrics-formatters";

it.each([
  [null, "—"], [0, "—"], [440, "440 ms"], [5200, "5,2 s"], [59_990, "1 min 0 s"], [339_000, "5 min 39 s"], [119_700, "2 min 0 s"],
])("writes %s ms as « %s »", (ms, text) => {
  expect(formatDurationMs(ms).replaceAll("\u00a0", " ")).toBe(text);
});
