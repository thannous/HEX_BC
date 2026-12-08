import { z } from "zod";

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
export const IDENTICAL_SYMBOLS_BACKDROP_NAMES: Record<IdenticalSymbolsBackdrop, string> = {
  fade: "Plan estompé",
  veil: "Voile sombre",
};

/** The palette, in the order shown: each colour reads on the washed plan as on the veil. */
export const IDENTICAL_SYMBOLS_COLORS = ["orange", "navy", "red", "green", "blue"] as const;
export type IdenticalSymbolsColor = (typeof IDENTICAL_SYMBOLS_COLORS)[number];
export const IDENTICAL_SYMBOLS_COLOR_NAMES: Record<IdenticalSymbolsColor, string> = {
  orange: "Orange",
  navy: "Bleu MergeOne",
  red: "Rouge",
  green: "Vert",
  blue: "Bleu vif",
};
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
export const IDENTICAL_SYMBOLS_INTENSITY_NAMES: Record<IdenticalSymbolsIntensity, string> = {
  light: "Légère",
  medium: "Moyenne",
  strong: "Forte",
};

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

/** The browser's entry for a member; one for the device when the member is not known yet. */
export function identicalSymbolsDisplayKey(viewer: { tenantId?: string | null; userId?: string | null }) {
  return `${PREFIX}${viewer.tenantId && viewer.userId ? JSON.stringify([viewer.tenantId, viewer.userId]) : "device"}`;
}

// When the browser keeps nothing (storage refused), a choice still lasts for the page.
const inPage = new Map<string, IdenticalSymbolsDisplay>();
const listeners = new Set<() => void>();
// One object per stored text, so that a store read twice gives the same value (useSyncExternalStore).
const parsed = new Map<string, IdenticalSymbolsDisplay>();

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * The member's choice, completed by the default where a part is missing or unknown (a colour removed later, a value
 * written by hand): a stored entry never breaks the display.
 */
export function readIdenticalSymbolsDisplay(key: string): IdenticalSymbolsDisplay {
  const kept = inPage.get(key);
  if (kept) return kept;
  let text: string | null = null;
  try {
    text = storage()?.getItem(key) ?? null;
  } catch {
    return IDENTICAL_SYMBOLS_DISPLAY_DEFAULT;
  }
  if (text === null) return IDENTICAL_SYMBOLS_DISPLAY_DEFAULT;
  const known = parsed.get(text);
  if (known) return known;
  let raw: unknown = null;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const record = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const shape = identicalSymbolsDisplaySchema.shape;
  const pick = <K extends keyof IdenticalSymbolsDisplay>(part: K) => {
    const value = shape[part].safeParse(record[part]);
    return (value.success ? value.data : IDENTICAL_SYMBOLS_DISPLAY_DEFAULT[part]) as IdenticalSymbolsDisplay[K];
  };
  const value = Object.freeze({ backdrop: pick("backdrop"), color: pick("color"), intensity: pick("intensity") });
  parsed.set(text, value);
  return value;
}

/** Keeps a choice for the member on this device, and tells every reader in this page. */
export function writeIdenticalSymbolsDisplay(key: string, value: IdenticalSymbolsDisplay) {
  const valid = identicalSymbolsDisplaySchema.safeParse(value);
  if (!valid.success) return;
  const next = Object.freeze({ ...valid.data });
  try {
    const store = storage();
    if (!store) throw new Error("no storage");
    store.setItem(key, JSON.stringify(next));
    inPage.delete(key);
  } catch {
    inPage.set(key, next);
  }
  listeners.forEach((listener) => listener());
}

/** Back to the default: the entry is forgotten, so a better default later reaches this member too. */
export function resetIdenticalSymbolsDisplay(key: string) {
  inPage.delete(key);
  try {
    storage()?.removeItem(key);
  } catch {
    // Nothing kept to forget.
  }
  listeners.forEach((listener) => listener());
}

/** For useSyncExternalStore: this page's changes, and another tab's through the storage event. */
export function subscribeIdenticalSymbolsDisplay(listener: () => void) {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key.startsWith(PREFIX)) listener();
  };
  if (typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}
