import { CONFIDENCE_DOUBT_CODES, type ConfidenceDoubtCode } from "@/lib/takeoff/confidence-doubts";
import { isAirNetwork, type NetworkCode } from "@/lib/takeoff/trade-keys";
import { isMeasuredNetwork, isModelSource } from "@/lib/takeoff/vectors/classify";
import { PT_PER_MM } from "@/lib/takeoff/vectors/geometry";
import { PARENT_NETWORK } from "@/lib/takeoff/vectors/legend";
import type { MeasuredNetwork, NetworkRun, ReviewExtent } from "@/lib/takeoff/vectors/measure";
import { BAND_MAX_PT, RUN_GAP_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import type { VectorPageReading } from "@/lib/takeoff/vectors/pipeline";
import { foldSubNetwork, subNetworkOfLabel } from "@/lib/takeoff/vectors/vocabulary";

// The doubts of a vector length (TI-749, rule version 1: confidence-doubts.ts). For a total T of a page (network n,
// material, DN, notation, sub-network), `mine` are the runs vectorItems counts in it (same network, material, DN, notation
// and sub-network their labels print: measure.ts rule 23), L
// their length; `family` the runs of a network related to n (n itself, its parent, its members, its siblings):
// - DN_NOT_READ, MATERIAL_NOT_READ: T has no DN, no material;
// - NETWORK_PARTLY_UNSIZED: T has a DN, and the family's runs without DN are longer than DOUBT_LENGTH_SHARE of L;
// - LENGTH_IN_FRAGMENTS: the runs of `mine` of at most FRAGMENT_MAX_PT make more than FRAGMENT_SHARE of L;
// - PARALLEL_TWIN_RUNS: the twin length is more than DOUBT_LENGTH_SHARE of L. Twin length: for each run a of
//   `mine`, the longest overlap along a with another run of the family parallel within TWIN_ANGLE_DEG, both ends of
//   which lie off a's line by at most BAND_MAX_PT and at least TWIN_MIN_OFFSET_PT (not the same axis), at most a's
//   length; summed over `mine`. For what a card proposes, a run that is not in T, whatever its network, counts too where it
//   lies on a's own axis (to RUN_GAP_PT, what makes one run): one pipe held twice;
// - SHARED_COLOUR_UNRESOLVED: the runs without network one of whose candidates is related to n are longer than
//   DOUBT_LENGTH_SHARE of L;
// - SCALE_NOT_CHECKED: the page scale is neither verified nor calibrated;
// - DN_FROM_NEIGHBOUR_ONLY: T has a DN, and no run of `mine` carries a label of its own;
// - DN_INHERITED_AT_BRANCH: T has a DN, and its runs « inherited » (branches given at a tee the DN of the pipe they
//   leave: measure.ts rule 21) are longer than DOUBT_LENGTH_SHARE of L;
// - DASHED_STROKE: a measured group of class n is drawn with a dash pattern of the PDF;
// - LABEL_CONFLICT: a run of the family has labels that disagree at one place;
// - LABEL_CROSSING_AMBIGUOUS: a run in this total has a size leader on an unjoined crossing;
// - CLASS_FROM_MODEL: a measured group of class n holds its class from a model, or T is what a card proposes;
// - CLASS_FROM_RULE: a measured group of class n holds its class from a geometric rule (group-rules.ts: same colour,
//   band, propagation);
// - CLASS_FROM_MEMBER: a measured group of class n holds its class from a member's correspondence on the plan page
//   (source « user »: user-correspondence.ts);
// - AIR_DUCT_EVIDENCE: n is an air duct's network (lot 1: its length is evidence only, never at high confidence);
// - AIR_DUCT_WIDTH_MISMATCH: n is an air duct's, T has a section, and a run of `mine` drawn as a band strays from it at
//   the scale (ductWidthMismatch).
// The four doubts read on the groups (dashes, a model's class, a rule's) are those of the page's network n, on every
// total of it: a run does not keep the groups its centreline comes from.
// « More than » is strict: a share exactly at the threshold is no doubt.

/** The bench's tolerance on lengths (±10 %, bench/score.ts BENCH_TOLERANCES.ml): a share under it cannot move a key out of it. */
export const DOUBT_LENGTH_SHARE = 0.1;
/** A total made mostly of runs no longer than FRAGMENT_MAX_PT. */
export const FRAGMENT_SHARE = 0.5;
/** A run no longer than twice the widest band the measure reads (measure-tolerances.ts BAND_MAX_PT): a dash, a cap, a piece. */
export const FRAGMENT_MAX_PT = 2 * BAND_MAX_PT;
/** Two runs this close in angle are parallel (the angle span of one angle class of the measure, measure-tolerances.ts). */
export const TWIN_ANGLE_DEG = 3;
/** Under this distance off a run's line, another run lies on the same axis: it is no twin. */
export const TWIN_MIN_OFFSET_PT = 0.05;

const TWIN_SINE = Math.sin((TWIN_ANGLE_DEG * Math.PI) / 180);

/** Whether a length makes one line whatever its sizes: held for a reason of the drawing. What a card proposes keeps a line for each size. */
export const isHeldWhole = (extent: ReviewExtent | undefined) => typeof extent === "string" && extent !== "proposed";

/** The runs a total counts, as vectorItems and vectorItemRecords select them. */
export function totalRuns(runs: readonly NetworkRun[],
  total: Pick<MeasuredNetwork, "network" | "material" | "dn" | "notation" | "reviewExtent" | "scale_zone" | "subNetwork">) {
  const subNetwork = total.subNetwork === undefined ? null : foldSubNetwork(total.subNetwork);
  // What is held for one reason makes one total for each network, whatever its sizes (measure.ts ReviewExtent).
  const sameSize = (run: NetworkRun) => isHeldWhole(total.reviewExtent) || (run.material === total.material && run.dn === total.dn
    && (run.notation ?? null) === (total.notation ?? null));
  return runs.filter((run) => run.network === total.network && sameSize(run)
    && run.reviewExtent === total.reviewExtent && run.scale_zone === total.scale_zone
    && sameSubNetwork(subNetworkOfLabel(run.label, run.network), subNetwork));
}

function sameSubNetwork(printed: string | null, folded: string | null) {
  return printed === null ? folded === null : folded !== null && foldSubNetwork(printed) === folded;
}

/** The same network, one the parent of the other, or two members of one parent (PARENT_NETWORK). */
export function relatedNetworks(left: NetworkCode, right: NetworkCode) {
  const leftParent = PARENT_NETWORK[left], rightParent = PARENT_NETWORK[right];
  return left === right || leftParent === right || rightParent === left || (leftParent !== undefined && leftParent === rightParent);
}

function lengthOf(runs: readonly NetworkRun[]) {
  return runs.reduce((total, run) => total + run.length_pt, 0);
}

/** The stretches of `run`, along it, beside which each run of `family` lies (see the header), between two distances off the line. */
export function twinStretches({ segment: { x0, y0, x1, y1 } }: NetworkRun, family: readonly NetworkRun[], least = TWIN_MIN_OFFSET_PT, most = BAND_MAX_PT): Array<[number, number]> {
  const length = Math.hypot(x1 - x0, y1 - y0);
  if (length <= 0) return [];
  const ux = (x1 - x0) / length, uy = (y1 - y0) / length;
  return family.flatMap(({ segment: s }): Array<[number, number]> => {
    const otherLength = Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
    if (otherLength <= 0 || Math.abs(ux * (s.y1 - s.y0) - uy * (s.x1 - s.x0)) / otherLength > TWIN_SINE) return [];
    const off0 = Math.abs((s.x0 - x0) * -uy + (s.y0 - y0) * ux);
    const off1 = Math.abs((s.x1 - x0) * -uy + (s.y1 - y0) * ux);
    // The run itself lies on its own axis: it is no twin.
    if (Math.max(off0, off1) > most || Math.min(off0, off1) < least) return [];
    const along0 = (s.x0 - x0) * ux + (s.y0 - y0) * uy, along1 = (s.x1 - x0) * ux + (s.y1 - y0) * uy;
    const from = Math.max(0, Math.min(along0, along1)), to = Math.min(length, Math.max(along0, along1));
    return to > from ? [[from, to]] : [];
  });
}

/** The twin length of `mine` among `family` (see the header), between two distances off the line. */
export function twinLength(mine: readonly NetworkRun[], family: readonly NetworkRun[], least?: number, most?: number) {
  return mine.reduce((sum, run) => {
    if (run.length_pt <= 0) return sum;
    const best = twinStretches(run, family, least, most).reduce((longest, [from, to]) => Math.max(longest, to - from), 0);
    return sum + Math.min(best, run.length_pt);
  }, 0);
}

/** How far a duct's drawn width may stray from its section at the scale: a quarter of it, and a point for the pens. */
export const DUCT_WIDTH_TOLERANCE = { share: 0.25, pt: 1 } as const;

/**
 * AIR_DUCT_WIDTH_MISMATCH: a run of `mine` drawn as a band (its two edges, an outline: 1 pt wide at least) whose width
 * strays from the section's width at the scale (a rectangle's first side, a round duct's diameter, in mm) by more than
 * DUCT_WIDTH_TOLERANCE: a section printed in centimetres, its sides swapped, another duct's label, or a wrong scale.
 */
function ductWidthMismatch(mine: readonly NetworkRun[], sectionMm: number, denominator: number | null | undefined) {
  if (!denominator || denominator <= 0) return false;
  const expected = (sectionMm / denominator) * PT_PER_MM;
  return mine.some((run) => run.width_pt >= 1 && Math.abs(run.width_pt - expected) > DUCT_WIDTH_TOLERANCE.share * expected + DUCT_WIDTH_TOLERANCE.pt);
}

/** The doubts of one network total of a reading, in the order of CONFIDENCE_DOUBT_CODES. */
export function vectorTotalDoubts(reading: Pick<VectorPageReading, "networks" | "groups" | "scale">, total: MeasuredNetwork): ConfidenceDoubtCode[] {
  const sourceRuns = reading.networks?.runs ?? [];
  const runs = total.scale_zone === undefined ? sourceRuns : sourceRuns.filter(run => run.scale_zone === total.scale_zone);
  const network = total.network;
  const mine = totalRuns(runs, total);
  // What a card proposes changes no doubt of another line (pipeline.ts withProposed); its own read the pens the card names.
  const proposed = total.reviewExtent === "proposed";
  const family = runs.filter((run) => run.network !== null && relatedNetworks(run.network, network) && (proposed || run.reviewExtent !== "proposed"));
  const length = lengthOf(mine);
  const over = (part: number, share: number) => part > share * length;
  const measured = reading.groups.filter((group) => (proposed ? total.proposedGroups?.includes(group.id) : group.class === network && isMeasuredNetwork(group)));
  const present: Record<ConfidenceDoubtCode, boolean> = {
    DN_NOT_READ: total.dn === null,
    MATERIAL_NOT_READ: total.material === null,
    NETWORK_PARTLY_UNSIZED: total.dn !== null && over(lengthOf(family.filter((run) => run.dn === null)), DOUBT_LENGTH_SHARE),
    LENGTH_IN_FRAGMENTS: over(lengthOf(mine.filter((run) => run.length_pt <= FRAGMENT_MAX_PT)), FRAGMENT_SHARE),
    PARALLEL_TWIN_RUNS: over(twinLength(mine, family), DOUBT_LENGTH_SHARE)
      || (proposed && over(twinLength(mine, runs.filter((run) => run.network !== null && !(run.network === network && run.reviewExtent === "proposed")), 0, RUN_GAP_PT), DOUBT_LENGTH_SHARE)),
    SHARED_COLOUR_UNRESOLVED: over(lengthOf(runs.filter((run) => run.network === null
      && run.candidates.some((candidate) => relatedNetworks(candidate, network)))), DOUBT_LENGTH_SHARE),
    SCALE_NOT_CHECKED: reading.scale.status !== "verified" && reading.scale.status !== "calibrated"
      && (total.scale_zone === undefined || reading.scale.zones?.[total.scale_zone]?.status !== "verified"),
    DN_FROM_NEIGHBOUR_ONLY: total.dn !== null && !mine.some((run) => run.attached === "label"),
    DN_INHERITED_AT_BRANCH: total.dn !== null && over(lengthOf(mine.filter((run) => run.attached === "inherited")), DOUBT_LENGTH_SHARE),
    DASHED_STROKE: measured.some((group) => group.dash !== null && group.dash !== ""),
    LABEL_CONFLICT: family.some((run) => run.attached === "conflict"),
    LABEL_CROSSING_AMBIGUOUS: mine.some((run) => run.reviewDiameterCrossing),
    CLASS_FROM_MODEL: proposed || measured.some((group) => isModelSource(group.source)),
    CLASS_FROM_RULE: measured.some((group) => group.source === "rule"),
    CLASS_FROM_MEMBER: measured.some((group) => group.source === "user") || (!proposed && reading.groups.some((group) => group.rest === network)),
    AIR_DUCT_EVIDENCE: isAirNetwork(network),
    AIR_DUCT_WIDTH_MISMATCH: isAirNetwork(network) && total.dn !== null && ductWidthMismatch(mine, total.dn,
      total.scale_zone === undefined ? reading.scale.denominator : reading.scale.zones?.[total.scale_zone]?.denominator ?? null),
  };
  return CONFIDENCE_DOUBT_CODES.filter((code) => present[code]);
}
