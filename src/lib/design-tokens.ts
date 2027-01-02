/**
 * The light-theme colours of src/styles/tokens.css, as literals, for the places that cannot read a CSS variable:
 * e-mails, whose clients drop stylesheets and custom properties, and canvas drawings. Each key is the camelCase name
 * of its `--token` (`brandCanvas` is `--brand-canvas`, `slate500` is `--slate-500`); design-tokens.test.ts checks every
 * value against tokens.css, so a change of the charte changes here too. The interface uses the CSS variables instead.
 */
export const DESIGN_TOKENS = {
  brandCanvas: "#faf9f5",
  brandInk: "#141413",
  brandSand: "#e8e6dc",
  brandBlue: "#1e3a5f",
  brandOrange: "#b45309",
  background: "#f0eee6",
  foreground: "#141413",
  foregroundSecondary: "#3d3d3a",
  mutedForeground: "#5e5d59",
  subtleForeground: "#67665f",
  surface: "#faf9f5",
  surfaceSubtle: "#f5f4ee",
  border: "#e0ddd2",
  borderSubtle: "#eceae2",
  borderStrong: "#c9c6ba",
  onDark: "#faf9f5",
  paper: "#ffffff",
  success: "#047857",
  successLight: "#d1fae5",
  successSubtle: "#ecfdf5",
  successBorder: "#a7f3d0",
  warning: "#92400e",
  warningLight: "#fef3c7",
  warningSubtle: "#fffbeb",
  warningBorder: "#fde68a",
  danger: "#b91c1c",
  dangerSubtle: "#fef2f2",
  dangerBorder: "#fecaca",
  info: "#1d4ed8",
  infoLight: "#dbeafe",
  infoSubtle: "#eff6ff",
  infoBorder: "#bfdbfe",
  violet: "#6d28d9",
  estimateFo: "#582687",
  estimateFoBg: "#ece6f2",
  estimateFoEdge: "#a683c6",
  estimateMo: "#114f9c",
  estimateMoBg: "#e7f4f7",
  estimateMoEdge: "#6398d5",
  estimateMemo: "#495968",
  estimateMemoBg: "#f4f6f8",
  estimateMemoEdge: "#9cabb9",
  estimateExcluded: "#a22725",
  estimateExcludedBg: "#fff5f4",
  estimateExcludedEdge: "#db8c89",
} as const;

export type DesignToken = keyof typeof DESIGN_TOKENS;

/** `#rrggbb` with an alpha channel, for a tint where rgba() and color-mix() are not safe (e-mail clients). */
export function withAlpha(hex: string, opacity: number): string {
  const alpha = Math.round(Math.min(1, Math.max(0, opacity)) * 255).toString(16).padStart(2, "0");
  return `${hex}${alpha}`;
}
