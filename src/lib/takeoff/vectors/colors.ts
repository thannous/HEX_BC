// Stroke colours of the vector reading (TI-662). pdfjs gives every colour
// space as #rrggbb (setStrokeRGBColor) and a pattern as « pattern ».
// - Near-white (« quasi-blanc »): lightness ≥ 0.75 and saturation < 0.25, or
//   lightness ≥ 0.93 whatever the hue. The architecture background of the
//   bench plans carries 2 to 49 % of the stroke length in such colours
//   (spike of 3/11/2026). Near-white strokes never count in the detection
//   badge, and are never classified as a network.
// - Grey (saturation < 0.1): the background also uses mid greys; a grey group
//   is never classified as a network by keyword (no legend draws a network in
//   grey on the bench plans), it stays for Decisions or the user.
// - Pale (lightness > 0.85, or > 0.75 with saturation < 0.45, TI-704): no rule
//   or model gives it a network on a colour page, and a label votes for it only
//   when its leader lands on it, never as a stroke of the band it lands on:
//   whether a light tint is the same network, the existing one or another level
//   waits for the client (D34).

export const NEAR_WHITE = { lightness: 0.75, saturation: 0.25, whiteLightness: 0.93 } as const;
export const GREY_SATURATION = 0.1;
export const PALE = { lightness: 0.85, lightnessLow: 0.75, saturation: 0.45 } as const;

export type Rgb = { r: number; g: number; b: number };

export function parseHexColor(value: string): Rgb | null {
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!match) return null;
  const n = Number.parseInt(match[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}

/** HSL lightness and saturation in [0, 1]. */
export function lightnessSaturation(rgb: Rgb) {
  const r = rgb.r / 255, g = rgb.g / 255, b = rgb.b / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  if (max === min) return { lightness, saturation: 0 };
  const saturation = lightness > 0.5 ? (max - min) / (2 - max - min) : (max - min) / (max + min);
  return { lightness, saturation };
}

export function isNearWhite(color: string) {
  const rgb = parseHexColor(color);
  if (!rgb) return false;
  const { lightness, saturation } = lightnessSaturation(rgb);
  return lightness >= NEAR_WHITE.whiteLightness || (lightness >= NEAR_WHITE.lightness && saturation < NEAR_WHITE.saturation);
}

export function isGrey(color: string) {
  const rgb = parseHexColor(color);
  return rgb !== null && lightnessSaturation(rgb).saturation < GREY_SATURATION;
}

/** Dark (lightness under 0.5): a coloured stroke a leader may land on, which takes no label vote (label-votes.ts). */
export function isDarkColor(color: string) {
  const rgb = parseHexColor(color);
  return rgb !== null && lightnessSaturation(rgb).lightness < 0.5;
}

/** Mid grey: grey, neither near-white nor dark. Black and dark greys draw pipes; a mid grey draws what is there already or another lot's. */
export function isMidGrey(color: string) {
  return isGrey(color) && !isNearWhite(color) && lightnessSaturation(parseHexColor(color)!).lightness >= 0.4;
}

/** Pale (TI-704 guard): a very light colour of a colour page is never a network. */
export function isPaleColor(color: string) {
  const rgb = parseHexColor(color);
  if (!rgb) return false;
  const { lightness, saturation } = lightnessSaturation(rgb);
  return lightness > PALE.lightness || (lightness > PALE.lightnessLow && saturation < PALE.saturation);
}

/** Where a colour stands on the wheel, in degrees; null for a grey, or no colour. */
export function hueOf(color: string): number | null {
  const rgb = parseHexColor(color);
  if (!rgb) return null;
  const { r, g, b } = rgb, top = Math.max(r, g, b), spread = top - Math.min(r, g, b);
  if (spread === 0) return null;
  return 60 * (top === r ? ((g - b) / spread + 6) % 6 : top === g ? (b - r) / spread + 2 : (r - g) / spread + 4);
}

/** Two colours of one name are closer than this on the wheel, in degrees: two greens, a brown and an orange. */
const FRANK_HUES = 30;

/** How far two colours are on the wheel, in degrees: 0 from a grey, which stands nowhere on it. */
export function hueGap(one: string, other: string) {
  const left = hueOf(one), right = hueOf(other);
  if (left === null || right === null) return 0;
  const turn = Math.abs(left - right);
  return Math.min(turn, 360 - turn);
}

/** Whether two pens' colours are told apart at first sight, whatever their shades. */
export const areFrankColors = (one: string, other: string) => hueGap(one, other) >= FRANK_HUES;

/** The least difference between the channels of a colour that tells a pen, over 255. */
const VIVID = 64;

/** A colour that tells one layer's pen from another's: neither grey nor pale nor nearly black, which write and draw everything. */
export function isPen(color: string | null | undefined): color is string {
  const rgb = color ? parseHexColor(color) : null;
  return rgb !== null && Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b) >= VIVID;
}
