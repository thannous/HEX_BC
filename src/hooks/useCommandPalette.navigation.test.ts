import { describe, expect, it } from "vitest";

import { buildNavGroups } from "@/lib/navigation/build-nav-groups";

import { assignmentCommands, buildNavigationItemsFromNavGroups, fuzzyMatch } from "./useCommandPalette";

describe("command palette navigation", () => {
  it("finds the current assignment by team vocabulary only in the administrator’s palette", () => {
    const path = "/dashboard/affaires/00000000-0000-4000-8000-000000000001";
    for (const word of ["affecter", "assigner", "équipe"]) {
      expect(assignmentCommands(path, "admin").find((item) => fuzzyMatch(word, item))?.href).toBe(path + "#affectation");
    }
    expect(assignmentCommands("/dashboard", "admin")[0].href).toBe("/dashboard/affaires");
    for (const role of ["director", "engineer", "viewer", null] as const) {
      expect(assignmentCommands(path, role)).toEqual([]);
    }
  });
  it.each(["admin", "director", "engineer", "viewer", null] as const)("limits the planning and Finance shortcuts for %s", (role) => {
    const groups = buildNavGroups({ role, uiMode: "simplified", featureFlags: { takeoffEnabled: false } });
    const commands = buildNavigationItemsFromNavGroups(groups);
    expect(commands.some(item => item.href === "/dashboard/planning")).toBe(role === "admin");
    expect(commands.some(item => item.href === "/dashboard/finance")).toBe(role === "admin");
  });

  it("finds the sections by the words of their pages", () => {
    const groups = buildNavGroups({ pathname: "/dashboard", role: "admin", uiMode: "expert", featureFlags: { takeoffEnabled: true } });
    const items = buildNavigationItemsFromNavGroups(groups);
    const byKeyword = (word: string) => items.filter(item => item.keywords?.includes(word)).map(item => item.label);
    expect(byKeyword("fournisseur")).toContain("Référentiel");
    expect(byKeyword("produit")).toContain("Référentiel");
    expect(byKeyword("indice")).toContain("Tarifs");
    expect(byKeyword("prix")).toContain("Tarifs");
    expect(byKeyword("trésorerie")).toContain("Finance");
    expect(byKeyword("facturation")).toContain("Finance");
  });
});
