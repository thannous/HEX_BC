import { proposeTranslation, registerPages, REGISTRATION, type PageAnchors, type Registration } from "@/lib/takeoff/rules/registration";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";

/**
 * The band two sheets of one level both draw (journal D90): a level drawn on two sheets, Z1 and Z2, that are two
 * rectangular views of one drawing overlapping by a band of the building (7 to 13 m on the owner's affaires). No line of
 * limit is drawn: what lies in the band is drawn on both sheets, and summing the sheets counts it twice.
 *
 * - The band comes from the registration of the two sheets (rules/registration.ts): the translation that brings the
 *   second sheet's metres onto the first's, from the building lines both draw. The band is where they coincide: the box
 *   of the building lines that land on one another (`matched_bounds`), in the first sheet's metres.
 * - Registered by registerPages (a text of the drawing on the building it lands, enough lines, a dominant candidate, a
 *   small residual), the band is unambiguous: « automatic ». Only proposed (proposeTranslation: the same lines decide, but
 *   its texts lie off the landed lines, grid bubbles along the band's edge), it waits for the member's confirmation.
 *   A member may refuse either. Nothing is counted once before the band is automatic or confirmed, and never once
 *   refused: errors fall on the side of a double count shown, never of an object dropped unseen.
 * - Two sheets whose common part covers most of either drawing (SHEET_BAND.maxShare) are no Z1/Z2 pair but two views of one
 *   zone (two networks of one plan, a revision): « same_view », never a band.
 * - A count mark (a retained mark of a poste) of the second sheet that falls, once in the first sheet's frame, within
 *   SHEET_BAND.duplicate_m of a retained mark of the same poste on the first sheet, both in the band, is a « doublon de
 *   bande »: one object drawn twice. Pairs are made one to one, nearest first; a pair the member called « deux éléments
 *   différents » is kept apart and never counted once. Across the bands of a level, an object is deducted once per
 *   extra sheet that draws it (levelDuplicates), never more.
 */

export const SHEET_BAND_VERSION = 1;

export const SHEET_BAND = {
  /** Common part above this share of either sheet's drawing: the same view, never a band. */
  maxShare: 0.6,
  /** Around the band: a mark on its edge (a symbol half in) still belongs to it. */
  margin_m: 0.5,
  /**
   * Two retained marks of one poste closer than this in one frame are one object. The registration residual is a few
   * millimetres (5 mm on the owner's R+1 Z1/Z2); a mark is placed on a symbol by hand, by its label or by its drawing, a
   * symbol a few tens of centimetres wide; two fixtures side by side stand 0.6 m apart or more.
   */
  duplicate_m: 0.3,
  /** A confirmation holds while the registration found again stays within this of the translation confirmed. */
  confirmTolerance_m: REGISTRATION.lineTolerance_m,
} as const;

/** A box [x0, y0, x1, y1]: metres of a sheet (from its top-left corner) or shares of its visible page. */
export type BandBox = [number, number, number, number];

export type SheetBand =
  | { status: "registered" | "proposed"; dx: number; dy: number; residual_m: number; lines: number; band: BandBox }
  | { status: "same_view"; dx: number; dy: number }
  | { status: "unregistered"; reason: Exclude<Registration, { status: "registered" }>["reason"] | "no_band" };

/** The box of a page's building lines: what its view draws. */
function drawingBox(anchors: PageAnchors): BandBox | null {
  if (!anchors.lines.length) return null;
  const xs = anchors.lines.flatMap(([x0, , x1]) => [x0, x1]);
  const ys = anchors.lines.flatMap(([, y0, , y1]) => [y0, y1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const area = ([x0, y0, x1, y1]: BandBox) => Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * The band of two sheets of one level, in `reference`'s metres, and what brings `other`'s metres onto it
 * (x_reference = x_other + dx). Deterministic: the same anchors give the same band.
 */
export function sheetBand(reference: PageAnchors, other: PageAnchors): SheetBand {
  const strict = registerPages(reference, other);
  const found: { status: "registered" | "proposed"; registration: Registration } | null = strict.status === "registered"
    ? { status: "registered", registration: strict } : (() => {
      const proposal = proposeTranslation(reference, other);
      return proposal.status === "registered" ? { status: "proposed" as const, registration: proposal } : null;
    })();
  if (!found || found.registration.status !== "registered") {
    return { status: "unregistered", reason: strict.status === "registered" ? "no_band" : strict.reason };
  }
  const { dx, dy, residual_m, lines, matched_bounds } = found.registration;
  if (Math.hypot(dx, dy) <= REGISTRATION.textCluster_m) return { status: "same_view", dx, dy };
  if (!matched_bounds) return { status: "unregistered", reason: "no_band" };
  const band: BandBox = [round(matched_bounds[0]), round(matched_bounds[1]), round(matched_bounds[2]), round(matched_bounds[3])];
  const own = drawingBox(reference);
  const theirs = drawingBox(other);
  const shares = [own, theirs].map((box) => (box && area(box) > 0 ? area(band) / area(box) : 1));
  if (shares.some((share) => share > SHEET_BAND.maxShare)) return { status: "same_view", dx, dy };
  return { status: found.status, dx, dy, residual_m, lines, band };
}

/** A sheet as a count mark's page knows it: its visible size in points at scale 1, and its scale (1/denominator). */
export type SheetFrame = { width: number; height: number; denominator: number };

const metresPerPoint = (denominator: number) => (MM_PER_POINT * denominator) / 1000;

/** A normalised point of a sheet in its metres. */
export function sheetMetres(sheet: SheetFrame, point: { x: number; y: number }): [number, number] {
  const scale = metresPerPoint(sheet.denominator);
  return [point.x * sheet.width * scale, point.y * sheet.height * scale];
}

function normalisedBox(sheet: SheetFrame, [x0, y0, x1, y1]: BandBox): BandBox | null {
  const scale = metresPerPoint(sheet.denominator);
  const clip = (value: number) => Math.min(1, Math.max(0, value));
  const box: BandBox = [clip(x0 / (sheet.width * scale)), clip(y0 / (sheet.height * scale)),
    clip(x1 / (sheet.width * scale)), clip(y1 / (sheet.height * scale))];
  return box[2] > box[0] && box[3] > box[1] ? box : null;
}

/** The band as each sheet shows it, in shares of its visible page (null when it falls outside the page). */
export function bandOnSheets(band: BandBox, dx: number, dy: number, reference: SheetFrame, other: SheetFrame) {
  return {
    reference: normalisedBox(reference, band),
    other: normalisedBox(other, [band[0] - dx, band[1] - dy, band[2] - dx, band[3] - dy]),
  };
}

/** Whether a sheet's metres lie in the band, with its margin. */
function inBand([x, y]: [number, number], band: BandBox) {
  const margin = SHEET_BAND.margin_m;
  return x >= band[0] - margin && x <= band[2] + margin && y >= band[1] - margin && y <= band[3] + margin;
}

export type BandMark = { id: string; x: number; y: number };
export type BandPair = { reference: string; other: string; distance_m: number; distinct: boolean };

/** The key of a pair of marks, in one order whatever the order given. */
export function bandPairKey(left: string, right: string) {
  return left < right ? `${left}|${right}` : `${right}|${left}`;
}

/**
 * The « doublons de bande » of one poste between two sheets: each mark of `other` in the band, brought into `reference`'s
 * frame, within SHEET_BAND.duplicate_m of a mark of `reference` in the band. One to one, nearest first (then by ids). A
 * pair the member separated (`distinct`, by bandPairKey) joins nothing and is listed apart, `distinct: true`.
 */
export function bandDuplicates(input: { band: BandBox; dx: number; dy: number; reference: SheetFrame; other: SheetFrame;
  referenceMarks: readonly BandMark[]; otherMarks: readonly BandMark[]; distinct: ReadonlySet<string> }): BandPair[] {
  const { band, dx, dy } = input;
  const ours = input.referenceMarks.map((mark) => ({ id: mark.id, at: sheetMetres(input.reference, mark) }))
    .filter(({ at }) => inBand(at, band));
  const theirs = input.otherMarks.map((mark) => {
    const [x, y] = sheetMetres(input.other, mark);
    return { id: mark.id, at: [x + dx, y + dy] as [number, number] };
  }).filter(({ at }) => inBand(at, band));
  const close: BandPair[] = [];
  for (const mine of ours) {
    for (const their of theirs) {
      const distance = Math.hypot(mine.at[0] - their.at[0], mine.at[1] - their.at[1]);
      if (distance > SHEET_BAND.duplicate_m) continue;
      close.push({ reference: mine.id, other: their.id, distance_m: round(distance),
        distinct: input.distinct.has(bandPairKey(mine.id, their.id)) });
    }
  }
  close.sort((left, right) => left.distance_m - right.distance_m || (left.reference < right.reference ? -1
    : left.reference > right.reference ? 1 : left.other < right.other ? -1 : left.other > right.other ? 1 : 0));
  const used = new Set<string>();
  const pairs: BandPair[] = [];
  for (const pair of close) {
    if (pair.distinct) continue;
    if (used.has(pair.reference) || used.has(pair.other)) continue;
    used.add(pair.reference);
    used.add(pair.other);
    pairs.push(pair);
  }
  return [...pairs, ...close.filter((pair) => pair.distinct)];
}

/**
 * The member's latest word on the pair of sheets. `exact`: given for these very sheets (the same copies, by their digests);
 * false when it was given for an earlier copy of either sheet (same plan and page, another digest).
 */
export type BandDecision = { decision: "confirmed" | "rejected"; dx: number; dy: number; exact: boolean };

/**
 * automatic: registered without ambiguity and not refused; confirmed: the member confirmed this translation on these
 * sheets; to_confirm: proposed (or registered on an ambiguous pair), not decided yet; to_confirm_again: decided for
 * another translation or another copy of a sheet; rejected: refused by the member; none: no band. A refusal, whatever
 * translation or copy it was given for, never lets the band count again by itself: the member confirms anew. Only an
 * automatic or confirmed band counts its doublons once.
 */
export type BandState = "automatic" | "confirmed" | "to_confirm" | "to_confirm_again" | "rejected" | "none";

/**
 * `ambiguous`: the pair is not known to be the two zones of one building and level (a zone or a building not read on
 * either sheet): a registered band is then only proposed.
 */
export function bandState(band: SheetBand, decision: BandDecision | null, options: { ambiguous?: boolean } = {}): BandState {
  if (band.status !== "registered" && band.status !== "proposed") return "none";
  const same = decision !== null && decision.exact
    && Math.hypot(decision.dx - band.dx, decision.dy - band.dy) <= SHEET_BAND.confirmTolerance_m;
  if (same && decision.decision === "rejected") return "rejected";
  if (same && decision.decision === "confirmed") return "confirmed";
  if (decision?.decision === "rejected") return "to_confirm_again";
  if (band.status === "registered" && !options.ambiguous) return "automatic";
  return decision ? "to_confirm_again" : "to_confirm";
}

export const bandCounts = (state: BandState) => state === "automatic" || state === "confirmed";

/** « Z1/Z2 »: the sheets by their zones (in order) when each reads its own, else by their names. */
export function bandSheetsLabel(...sheets: ReadonlyArray<{ zone: string | null; name: string }>) {
  const zones = sheets.map((sheet) => sheet.zone);
  if (zones.every((zone): zone is string => Boolean(zone)) && new Set(zones).size === zones.length) return [...zones].sort().join("/");
  return sheets.map((sheet) => sheet.name).join(" / ");
}

/**
 * « dont 2 à compter une fois sur la bande commune Z1/Z2 : 2 à déduire », or null without a doublon to count once. The
 * poste's quantity and its send still add the sheets (the deduction is not carried there yet): the words never say a
 * total is already deducted.
 */
export function bandDuplicatesSentence(duplicates: number, sheets: string) {
  if (duplicates <= 0) return null;
  return `dont ${duplicates} à compter une fois sur la bande commune ${sheets} : ${duplicates} à déduire`;
}

/**
 * The doublons of a level counted once across all its bands: each mark at most once whatever the number of sheets (three
 * sheets drawing one object give two doublons, never more), nearest first. `pairs` are the counting pairs of every band;
 * returns the keys (bandPairKey) of those counted.
 */
export function levelDuplicates(pairs: ReadonlyArray<{ reference: string; other: string; distance_m: number }>): Set<string> {
  const ordered = [...pairs].sort((left, right) => left.distance_m - right.distance_m
    || bandPairKey(left.reference, left.other).localeCompare(bandPairKey(right.reference, right.other)));
  const counted = new Set<string>();
  // Marks joined into one object: a union of marks, each object deducted (size - 1) times at most.
  const object = new Map<string, string>();
  const root = (mark: string): string => {
    const parent = object.get(mark);
    if (!parent || parent === mark) return mark;
    const top = root(parent);
    object.set(mark, top);
    return top;
  };
  for (const pair of ordered) {
    const [left, right] = [root(pair.reference), root(pair.other)];
    if (left === right) continue;
    object.set(left, right);
    counted.add(bandPairKey(pair.reference, pair.other));
  }
  return counted;
}
