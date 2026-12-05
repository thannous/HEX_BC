import { describe, expect, it } from "vitest";

import { buildNavGroups } from "@/lib/navigation/build-nav-groups";

import { buildNavigationItemsFromNavGroups } from "./useCommandPalette";

describe("command palette navigation", () => {
  it("finds the sections by the words of their pages", () => {
    const groups = buildNavGroups({ pathname: "/dashboard", role: "admin", uiMode: "expert", featureFlags: { takeoffEnabled: true } });
    const items = buildNavigationItemsFromNavGroups(groups);
    const byKeyword = (word: string) => items.filter(item => item.keywords?.includes(word)).map(item => item.label);
    expect(byKeyword("fournisseur")).toContain("Référentiel");
    expect(byKeyword("produit")).toContain("Référentiel");
    expect(byKeyword("indice")).toContain("Tarifs");
    expect(byKeyword("prix")).toContain("Tarifs");
  });
});
