import { expect, it } from "vitest";
import { projectReferenceForDisplay } from "./reference";
import { hasOfferLimitsText } from "./offer-choice";
import { withBasis } from "./offer-basis";
import { PRELIMINARY_TITLE, preliminaryOffer, togglePreliminary } from "./preliminary";

it("derives only the assigned DEV number, keeping explicit project identifiers", () => {
  expect(projectReferenceForDisplay(" REF-CLIENT ", "ABC-DEV-2612-3")).toBe("REF-CLIENT");
  expect(projectReferenceForDisplay(" ", "ABC-DEV-2612-3_V12")).toBe("ABC-DEV-2612-3");
  expect(projectReferenceForDisplay(null, "HEX_D12345AB")).toBeNull();
  expect(projectReferenceForDisplay(null, "ABC-DEV-2612-")).toBeNull();
  expect(projectReferenceForDisplay()).toBeNull();
});

it("toggles a complete notice separately from basis and exclusions", () => {
  const text = withBasis(["Plan A · réf. aabbccddeeff"], "Hors travaux annexes");
  expect(togglePreliminary(togglePreliminary(text))).toBe(text);
  expect(preliminaryOffer(togglePreliminary(text)).preliminary).toBe(true);
  expect(preliminaryOffer(PRELIMINARY_TITLE + " du tiers").preliminary).toBe(false);
  expect(preliminaryOffer(null).preliminary).toBe(false);
  expect(hasOfferLimitsText(togglePreliminary("Néant."))).toBe(false);
  expect(hasOfferLimitsText(togglePreliminary(text))).toBe(true);
});
