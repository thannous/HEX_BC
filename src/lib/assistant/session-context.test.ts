import { expect, it } from "vitest";

import { assistantContextForPath, assistantSessionContextSchema } from "./session-context";

it.each(["/dashboard", "/dashboard/"])("sends the home context for %s", (pathname) => {
  expect(assistantSessionContextSchema.parse(assistantContextForPath(pathname))).toEqual({ kind: "home" });
});

it("keeps general help for dashboard pages without a dedicated context", () => {
  expect(assistantContextForPath("/dashboard/profile")).toEqual({ kind: "help" });
});
