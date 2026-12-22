import { parseHexColor, type Rgb } from "../../vectors/colors";

/**
 * How a copy of a symbol compares with its model, the drawing framed or tapped (symbols.ts). The matcher finds a copy by
 * its outline, at any angle, mirrored, from a quarter to four times the model's size; it then judges it:
 * - its lettering differs (the text of the page's text layer inside its outline, or the small strokes drawn there, under
 *   the same transformation): it is another symbol, set aside and only counted (« écartée : texte différent »);
 * - else each doubt below makes it a question to the member, never a copy counted:
 *   - `pen`: its strokes are of a clearly different colour or grey (an existing installation in grey, another network);
 *   - `size`: drawn at a scale more than SIZE_TOLERANCE from the page's reference (referenceScale);
 *   - `fill`: filled where the model is hollow, or the reverse, or filled by another rule (even-odd, nonzero);
 *   - `notext`: the model holds lettering, the copy none; `text`: the copy holds lettering, the model none;
 *   - `stroke`: matching the drawing required joining strokes or discounting a hatch;
 *   - `hidden`: a part of the drawing is not printed there (count-marks-symbol-ink.ts), covered or missing.
 * A copy without doubt is the same symbol.
 */
export const SYMBOL_DOUBTS = ["pen", "size", "fill", "notext", "text", "stroke", "hidden"] as const;
export type SymbolDoubt = (typeof SYMBOL_DOUBTS)[number];

/**
 * The share of the reference scale a copy may stray from and still be the same symbol: 15 %, inclusive (with half a
 * percent for the rounding of the extracted vertices). Calibrated on the count bench's fictional copies
 * (fiction-copies.ts): copies at 0.9 and 1.12 times are the same symbol there, at 0.75, 1.35 and 1.6 times another size.
 */
export const SIZE_TOLERANCE = 0.15;
const SIZE_ROUNDING = 0.005;

/**
 * The colour difference past which two pens differ: CIE76 ΔE 25. Black against a CAD export's near black (#1a1a1a, ΔE 9)
 * or a dark grey of anti-aliasing stays the same pen; against a mid grey (#808080, ΔE 54), a dark grey (#555555, ΔE 36) or
 * a blue, it does not.
 */
export const PEN_DIFFERENCE = 25;

/** The questions the review presents one by one, most probable first; the rest are announced, not presented. */
export const QUESTIONS_PRESENTED = 40;

/**
 * What a list of at most `limit` copies shows: the copies without doubt first, then at most QUESTIONS_PRESENTED questions,
 * the most probable first; `unpresented` is every question left out once every limit applies, announced only.
 */
export function presentQuestions<T>(copies: readonly T[], questions: readonly T[], limit: number) {
  const kept = Math.max(0, Math.min(questions.length, QUESTIONS_PRESENTED, limit - copies.length));
  return { shown: [...copies.slice(0, limit), ...questions.slice(0, kept)], unpresented: questions.length - kept };
}

function linear(channel: number) {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function lab({ r, g, b }: Rgb) {
  const [R, G, B] = [linear(r), linear(g), linear(b)];
  const x = (0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047;
  const y = 0.2126 * R + 0.7152 * G + 0.0722 * B;
  const z = (0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883;
  const f = (t: number) => t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116;
  return { l: 116 * f(y) - 16, a: 500 * (f(x) - f(y)), b: 200 * (f(y) - f(z)) };
}

/** The CIE76 difference of two pens (#rrggbb); 0 when either is not a plain colour (a pattern), which tells nothing. */
export function penDifference(left: string, right: string) {
  const a = parseHexColor(left), b = parseHexColor(right);
  if (!a || !b) return 0;
  const p = lab(a), q = lab(b);
  return Math.hypot(p.l - q.l, p.a - q.a, p.b - q.b);
}

/** Lettering as compared: its pieces in reading order, joined, in lower case, without spaces (« V M C » is « vmc »). */
export function normalizedLettering(pieces: readonly string[]) {
  return pieces.join("").normalize("NFKC").toLocaleLowerCase("fr").replace(/\s+/gu, "");
}

/** How far a scale strays from the reference, as a ratio at least 1 (twice or half the size: 2). */
export function sizeRatio(scale: number, reference: number) {
  const ratio = scale / reference;
  return ratio >= 1 ? ratio : 1 / ratio;
}

export const sameSize = (scale: number, reference: number) => sizeRatio(scale, reference) <= 1 + SIZE_TOLERANCE + SIZE_ROUNDING;

/**
 * The scale the copies of a page are measured against: the model's own (1) when another copy is drawn at its size, or
 * when no other copy is; else the size most copies share (a sheet printed smaller, a legend's sample drawn larger than
 * the plan's symbols): the largest group of copies within SIZE_TOLERANCE of one another, the model among them when it is
 * on the page, the nearest to the model's size on a tie, by its median. `model`: the copy that is the model itself.
 */
export function referenceScale(pins: readonly { scale: number; model?: boolean }[]) {
  const others = pins.filter((pin) => !pin.model).map((pin) => pin.scale);
  if (!others.length || others.some((scale) => sameSize(scale, 1))) return 1;
  const scales = pins.map((pin) => pin.scale).sort((a, b) => a - b);
  let best: number[] = [];
  for (const scale of scales) {
    const group = scales.filter((other) => sameSize(other, scale));
    const better = group.length > best.length
      || (group.length === best.length && sizeRatio(group[group.length >> 1], 1) < sizeRatio(best[best.length >> 1], 1));
    if (better) best = group;
  }
  return best[best.length >> 1];
}

/** The copies with `size` among their doubts when they stray from the reference scale; never the model itself. */
export function withSizeDoubt<T extends { scale: number; doubts: readonly SymbolDoubt[]; model?: boolean }>(pins: readonly T[],
  reference: number): T[] {
  return pins.map((pin) => pin.model || sameSize(pin.scale, reference) || pin.doubts.includes("size") ? pin
    : { ...pin, doubts: SYMBOL_DOUBTS.filter((doubt) => doubt === "size" || pin.doubts.includes(doubt)) });
}

const WEIGHTS: Record<Exclude<SymbolDoubt, "size">, number> = { pen: 0.5, fill: 0.45, notext: 0.55, text: 0.55, stroke: 0.4, hidden: 0.6 };

/**
 * How likely a copy is the model's symbol, in (0, 1]: 1 without doubt; each doubt lowers it, a size the more it strays.
 * Orders the questions (the most probable first), never decides one.
 */
export function copyLikelihood(doubts: readonly SymbolDoubt[], ratio = 1) {
  let value = doubts.length ? 0.95 : 1;
  for (const doubt of doubts) value *= doubt === "size" ? Math.min(1, 0.8 / Math.max(1, ratio) ** 2) : WEIGHTS[doubt];
  return Math.round(Math.max(0.01, value) * 1000) / 1000;
}

/**
 * The method version of a symbol proposal found in the vector drawing (count-mark-reading.ts): « symbol-v2 » for a copy
 * without doubt, « symbol-v2.q.pen.size » for a question and its doubts. `text` stands for `notext` beside it, as the
 * matcher judges (lettering in another form on each side): 32 characters at most, as the proposals take.
 */
export const SYMBOL_VECTOR_VERSION = "symbol-v2";
// Keep the existing spelling for all historical proposals. A repaired or partly hidden drawing uses short
// codes after "stroke" or "hidden" so even the longest combination fits the 32-character field.
const LEADING = ["stroke", "hidden"] as const;
export function symbolDoubtVersion(doubts: readonly SymbolDoubt[]) {
  const written = SYMBOL_DOUBTS.filter((doubt) => doubts.includes(doubt) && !(doubt === "notext" && doubts.includes("text")));
  const leading = LEADING.find((doubt) => written.includes(doubt));
  if (leading) return [SYMBOL_VECTOR_VERSION, "q", leading,
    ...written.filter((doubt) => doubt !== leading).map((doubt) => doubt[0])].join(".");
  return written.length ? [SYMBOL_VECTOR_VERSION, "q", ...written].join(".") : SYMBOL_VECTOR_VERSION;
}

/** The doubts a proposal's method version carries, none for a copy without doubt or another method's version. */
export function symbolDoubtsOf(methodVersion: string | null | undefined): SymbolDoubt[] {
  const prefix = SYMBOL_VECTOR_VERSION + ".q.";
  if (!methodVersion?.startsWith(prefix)) return [];
  const codes = methodVersion.slice(prefix.length).split(".");
  // "stroke" is never shortened: its letter stands for "size".
  const short = LEADING.some((doubt) => doubt === codes[0]);
  return SYMBOL_DOUBTS.filter((doubt) => codes.includes(doubt) || (short && doubt !== "stroke" && codes.includes(doubt[0])));
}
