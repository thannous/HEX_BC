import { describe, expect, it } from "vitest";

import { askedPage, loginPathFor } from "./asked-page";

const throughLogin = (href: string) => {
  const login = new URL(loginPathFor(new URL(href, "https://app.example.invalid")), "https://app.example.invalid");
  expect(login.pathname).toBe("/login");
  return askedPage(login.searchParams.get("next"));
};

describe("the page asked before signing in", () => {
  it.each(["/dashboard/estimates/assemblies?statut=a-valider", "/dashboard/affaires/11111111-1111-4111-8111-111111111111?view=quantities&item=a%26b"])(
    "comes back after the login page: %s", (href) => {
      expect(throughLogin(href)).toBe(href);
    });

  it("leaves the login address bare for the home page and drops the client navigation's mark", () => {
    expect(loginPathFor({ pathname: "/dashboard", search: "" })).toBe("/login");
    expect(loginPathFor({ pathname: "/dashboard", search: "?_rsc=1a2b" })).toBe("/login");
    expect(throughLogin("/dashboard/affaires?_rsc=1a2b&page=2")).toBe("/dashboard/affaires?page=2");
  });

  it.each([null, "", "/login", "/dashboard/../login", "/dashboard/%2e%2e/api/x", "//evil.invalid/dashboard", "https://evil.invalid/dashboard",
    "/dashboardevil", "/\\evil.invalid", "javascript:alert(1)", " /dashboard/affaires"])("opens the home page instead of %j", (next) => {
    expect(askedPage(next)).toBe("/dashboard");
  });
});
