import { describe, expect, it } from "vitest";

import { sendVersionOf } from "@/components/takeoff/send-dialog/send-destination";

// Labels as the server writes them (send-plan.ts), for fictional versions.

describe("sendVersionOf", () => {
  it("reads a draft's label: the version with its title, its number and variant alone, and its status", () => {
    expect(sendVersionOf("V2 · brouillon")).toEqual({ name: "V2", short: "V2", status: "Brouillon" });
    expect(sendVersionOf("V2 B — Lot plomberie · brouillon")).toEqual({ name: "V2 B — Lot plomberie", short: "V2 B", status: "Brouillon" });
  });

  it("says no status the label does not say", () => {
    expect(sendVersionOf("V3 — Variante chaufferie")).toEqual({ name: "V3 — Variante chaufferie", short: "V3", status: null });
  });

  it("reads nothing from a missing or blank label", () => {
    expect(sendVersionOf(null)).toBeNull();
    expect(sendVersionOf(undefined)).toBeNull();
    expect(sendVersionOf("   ")).toBeNull();
  });

  it("trims the label before reading it", () => {
    expect(sendVersionOf("  V1 · brouillon  ")).toEqual({ name: "V1", short: "V1", status: "Brouillon" });
  });
});
