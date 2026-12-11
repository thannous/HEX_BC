import { expect, it } from "vitest";
import { affectedJourneys } from "../../scripts/tester-army/affected";
import { LOGIN_SETUP } from "../../scripts/tester-army/journey-selections.mjs";

const empty = { mode: "none" as const, files: [], reason: "docs" };
const fullOnly = { mode: "files" as const, reason: "takeoff", files: [LOGIN_SETUP, "plan.e2e.ts"] };

it("combines affected journeys once and leaves login to the runner", () => {
  expect(affectedJourneys({ mode: "files", files: [LOGIN_SETUP, "estimate.e2e.ts", "plan.e2e.ts"], reason: "", fullOnly }))
    .toEqual(["estimate.e2e.ts", "plan.e2e.ts"]);
  expect(affectedJourneys({ ...empty, fullOnly })).toEqual(["plan.e2e.ts"]);
  expect(affectedJourneys({ ...empty, fullOnly: empty })).toEqual([]);
});

it("requires a deliberate subset for shared changes and rejects incomplete selections", () => {
  expect(() => affectedJourneys({ ...empty, mode: "full", reason: "shared", fullOnly })).toThrow("shared");
  expect(() => affectedJourneys({ ...empty, mode: "files", files: [LOGIN_SETUP], fullOnly: empty })).toThrow("business");
});
