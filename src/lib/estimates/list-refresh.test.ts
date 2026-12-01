import { expect, it } from "vitest";

import { estimateListRefreshInterval } from "./list-refresh";

it("reads the estimate list on a timer only while an estimate is being sent", () => {
  expect(estimateListRefreshInterval(undefined)).toBe(0);
  expect(estimateListRefreshInterval([{ status: "draft" }, { status: "sent" }, { status: "accepted" }])).toBe(0);
  expect(estimateListRefreshInterval([{ status: "sent" }, { status: "sending" }])).toBe(30_000);
});
