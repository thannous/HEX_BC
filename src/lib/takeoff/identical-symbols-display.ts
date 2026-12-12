import { z } from "zod";

import { createViewerPreference } from "./browser-preference-store";

/**
 * How « Symboles identiques » sets its copies apart from the plan, as the member chose it in the bar's « Affichage »:
 * - the backdrop: « Plan estompé » washes the plan toward the paper and repaints each copy's strokes in the colour, or
 *   « Voile sombre » lays a veil of ink over the plan and leaves the copies in clear windows;
 * - the colour of the copies (their rings, and their strokes on the washed plan), from the design tokens;
 * - the intensity of the backdrop, in three steps.
 *
 * Kept per device, in the browser, one entry per member (tenant and user): a tablet read outdoors and a desk screen do
 * not want the same backdrop, and nothing about it belongs to the affaire or to other members. Nothing is written to the
 * server. A choice the browser cannot keep lasts for the page; another tab learns it at once.
 */

export const IDENTICAL_SYMBOLS_BACKDROPS = ["fade", "veil"] as const;
export type IdenticalSymbolsBackdrop = (typeof IDENTICAL_SYMBOLS_BACKDROPS)[number];

/** The palette, in the order shown: each colour reads on the washed plan as on the veil. */
export const IDENTICAL_SYMBOLS_COLORS = ["orange", "navy", "red", "green", "blue"] as const;
export type IdenticalSymbolsColor = (typeof IDENTICAL_SYMBOLS_COLORS)[number];
/** The design token each colour is drawn with. */
export const IDENTICAL_SYMBOLS_COLOR_TOKENS: Record<IdenticalSymbolsColor, string> = {
  orange: "var(--brand-orange)",
  navy: "var(--brand-accent)",
  red: "var(--danger)",
  green: "var(--success)",
  blue: "var(--info)",
};

export const IDENTICAL_SYMBOLS_INTENSITIES = ["light", "medium", "strong"] as const;
export type IdenticalSymbolsIntensity = (typeof IDENTICAL_SYMBOLS_INTENSITIES)[number];

export const identicalSymbolsDisplaySchema = z.object({
  backdrop: z.enum(IDENTICAL_SYMBOLS_BACKDROPS),
  color: z.enum(IDENTICAL_SYMBOLS_COLORS),
  intensity: z.enum(IDENTICAL_SYMBOLS_INTENSITIES),
});
export type IdenticalSymbolsDisplay = z.infer<typeof identicalSymbolsDisplaySchema>;

/** What a member sees before choosing anything: the plan washed out, the copies in orange. */
export const IDENTICAL_SYMBOLS_DISPLAY_DEFAULT: IdenticalSymbolsDisplay = Object.freeze({
  backdrop: "fade",
  color: "orange",
  intensity: "medium",
});

const PREFIX = "mergeone:takeoff:identical-symbols-display:v1:";

const display = createViewerPreference(PREFIX, IDENTICAL_SYMBOLS_DISPLAY_DEFAULT, (record) => {
  const shape = identicalSymbolsDisplaySchema.shape;
  const pick = <K extends keyof IdenticalSymbolsDisplay>(part: K) => {
    const value = shape[part].safeParse(record[part]);
    return (value.success ? value.data : IDENTICAL_SYMBOLS_DISPLAY_DEFAULT[part]) as IdenticalSymbolsDisplay[K];
  };
  return Object.freeze({ backdrop: pick("backdrop"), color: pick("color"), intensity: pick("intensity") });
});

export const identicalSymbolsDisplayKey = display.key;
export const readIdenticalSymbolsDisplay = display.read;
export const subscribeIdenticalSymbolsDisplay = display.subscribe;

/** Keeps a choice for the member on this device, and tells every reader in this page. */
export function writeIdenticalSymbolsDisplay(key: string, value: IdenticalSymbolsDisplay) {
  const valid = identicalSymbolsDisplaySchema.safeParse(value);
  if (valid.success) display.write(key, Object.freeze({ ...valid.data }));
}

export function resetIdenticalSymbolsDisplay(key: string) {
  display.write(key, null);
}
