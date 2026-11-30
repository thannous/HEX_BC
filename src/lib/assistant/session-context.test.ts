import { expect, it } from "vitest";

import { assistantPageForPath, assistantPageInfo } from "./page-context";
import { assistantContextForPath, assistantSessionContextSchema } from "./session-context";

it.each(["/dashboard", "/dashboard/"])("sends the home context for %s", (pathname) => {
  expect(assistantSessionContextSchema.parse(assistantContextForPath(pathname))).toEqual({ kind: "home" });
});

it("keeps general help for dashboard pages without a dedicated context", () => {
  expect(assistantContextForPath("/dashboard/profile")).toEqual({ kind: "help" });
});

it.each([
  ["/dashboard/affaires/6d55a2a1-bdb0-4a9b-804d-7cbf5948e236/plans", "Plans"],
  ["/dashboard/estimates/775791de-d203-4270-8fb1-faf5357ba8dc/diff", "Comparaison de versions"],
])("identifies %s by its view rather than its parent section", (pathname, label) => {
  const page = assistantPageForPath(pathname);
  expect(page && assistantPageInfo(page).page).toBe(label);
});
