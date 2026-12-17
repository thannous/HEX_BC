import type { SettingsSection } from "./editor-settings-state";

const legacy = {
  margin: "estimate-margin-mode-label", discount: "estimate-discount-section",
  tax: "estimate-tax", rounding: "estimate-rounding", general: "estimate-project-name", exclusions: "estimate-exclusions",
} satisfies Record<SettingsSection, string>;
const v3 = { ...legacy, margin: null, discount: "estimate-v3-discount-amount", tax: "estimate-v3-tax-rate", rounding: "estimate-v3-rounding" };

export function settingsAnchor(section: SettingsSection, engine3: boolean) {
  return engine3 ? v3[section] : legacy[section];
}

export const legacyPricingInputs = { margin: "estimate-margin", discount: "estimate-discount" } as const;

export function findSettingsAnchor(section: SettingsSection, engine3: boolean) {
  // V3 has no legacy margin field. Its price controls are the sale coefficients.
  if (engine3 && section === "margin") return document.getElementById("estimate-v3-sale-coefficient-fo");
  if (!engine3 && (section === "margin" || section === "discount")) {
    const input = document.getElementById(legacyPricingInputs[section]);
    if (input) return input;
  }
  const id = settingsAnchor(section, engine3);
  return id ? document.getElementById(id) : null;
}
