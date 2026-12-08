import { isValidElement } from "react";
import { describe, expect, it } from "vitest";

import { buildNavGroups } from "@/lib/navigation/build-nav-groups";

import { AFFAIRE_PURCHASING, AFFAIRE_SECTIONS } from "./sections";

describe("the affaire's sections", () => {
  it("never wear an icon of the rail, which stands beside them", () => {
    const railIcons = new Set((["admin", "director", "engineer"] as const).flatMap((role) =>
      buildNavGroups({ pathname: "/dashboard/affaires", role, uiMode: "expert", featureFlags: { takeoffEnabled: true } })
        .flatMap((group) => [group.icon, ...group.items.map((item) => item.icon)]))
      .filter(isValidElement).map((icon) => icon.type));
    expect(railIcons.size).toBeGreaterThan(5);
    const shared = [...AFFAIRE_SECTIONS, AFFAIRE_PURCHASING].filter(({ icon }) => railIcons.has(icon)).map(({ label }) => label);
    expect(shared).toEqual([]);
  });
});
