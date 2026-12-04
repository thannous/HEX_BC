// OCR ink routine from OpenTakeoff v1.0.16 (AGPL-3.0), ocr/ink.ts.
// This blob (a2abc3d0bed133b844d60d4fd10dba8da248e097) was also published under
// Apache-2.0 at 84c7f48e458f6cd74f694e3a970dd011c73a8f2e. The adaptation uses that grant.
// Copyright 2026 Kentucky AI and the OpenTakeoff contributors.
// MergeOne changes: extracted the function and local constants from the engine options.
/** Chroma at or below this leaves the pixel untouched. */
export const INK_NEUTRAL_MAX = 8;
/** Chroma at or above this gets full luma. */
export const INK_FULL_AT = 24;

/** Gray the colored pixels of an RGBA tile in place for ppu's recognition.
 * Per pixel, with chroma c = max − min of R, G, B and
 * Y = 0.299R + 0.587G + 0.114B:
 * c ≤ INK_NEUTRAL_MAX leaves all four bytes as they are; otherwise each of
 * R, G and B becomes X + w·(Y − X) for its own value X, with
 * w = (c − INK_NEUTRAL_MAX) / (INK_FULL_AT − INK_NEUTRAL_MAX) capped at 1,
 * so c ≥ INK_FULL_AT gives R = G = B = Y. The clamped array rounds to the
 * nearest byte; alpha is kept. Returns true when any pixel had chroma above
 * INK_NEUTRAL_MAX (even if rounding kept its bytes), false when the tile is
 * untouched. Throws a RangeError when the length isn't a whole number of
 * pixels. */
export function inkToGray(rgba: Uint8ClampedArray): boolean {
  if (rgba.length % 4 !== 0) throw new RangeError(`RGBA length ${rgba.length} is not a multiple of 4`);
  const ramp = INK_FULL_AT - INK_NEUTRAL_MAX;
  let colored = false;
  for (let p = 0; p < rgba.length; p += 4) {
    const r = rgba[p], g = rgba[p + 1], b = rgba[p + 2];
    const c = Math.max(r, g, b) - Math.min(r, g, b);
    if (c <= INK_NEUTRAL_MAX) continue;
    colored = true;
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    const w = Math.min(1, (c - INK_NEUTRAL_MAX) / ramp);
    rgba[p] = r + w * (y - r);
    rgba[p + 1] = g + w * (y - g);
    rgba[p + 2] = b + w * (y - b);
  }
  return colored;
}
