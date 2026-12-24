import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { isMeasuredNetwork, isNetworkClass, LABEL_AGREEMENT, soleFluidBands, strayLeaderLanding, type GroupClass } from "@/lib/takeoff/vectors/classify";
import { isDarkColor as isDark, isGrey, isPaleColor, isPen } from "@/lib/takeoff/vectors/colors";
import { SegmentIndex, distanceToSegment, orientation, orientationGap } from "@/lib/takeoff/vectors/geometry";
import type { LabelBlock } from "@/lib/takeoff/vectors/labels";
import { darkLeaderIndex, traceLeaderTips, type LeaderTrace } from "@/lib/takeoff/vectors/label-leaders";
import { inkOf } from "@/lib/takeoff/vectors/label-pens";
import { DIRECT_TINT_LABEL_DISTANCE_PT, heldLegendGroups, heldNetworkFits, pointsAtHeldInlineStroke } from "@/lib/takeoff/vectors/label-review";
import { labelledLines } from "@/lib/takeoff/vectors/labelled-lines";
import { commonNetwork, isTintOrShade } from "@/lib/takeoff/vectors/legend";
import { ANGLE_SPAN, BAND_GAP_PT, LEADER_REACH_PT } from "@/lib/takeoff/vectors/measure-tolerances";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { ON_LINE_PT } from "@/lib/takeoff/vectors/pipe-edges";
import { besideName } from "@/lib/takeoff/vectors/pipe-names";
import { buildingPens } from "@/lib/takeoff/vectors/symbol-strokes";
import { printedSize, type VectorClass } from "@/lib/takeoff/vectors/vocabulary";

// A change to the label votes changes the classes of a page's groups: it moves VECTOR_READING_VERSION (pipeline.ts),
// as TI-760 (14) and TI-704 (27) did.

/** Votes needed, and agreement among them, for a label vote to classify a colour group. */
export const LABEL_VOTES = { minimum: 2, agreement: LABEL_AGREEMENT } as const;
/** Votes for its network a colour needs, classified by its own votes, to stand as the proof of its tint family. */
export const LABEL_FAMILY = { provenVotes: 5 } as const;

/** The leading network of a tally, its votes and all the votes. */
function leadingVote(tally: ReadonlyMap<NetworkCode, number>) {
  const total = [...tally.values()].reduce((sum, count) => sum + count, 0);
  const [network, count] = [...tally.entries()].sort((left, right) => right[1] - left[1])[0];
  return { network, count, total };
}

/** A leader takes its label this far from it at least, in text heights: a shorter one is a stroke of the line the name is written on. */
const LED_AWAY_HEIGHTS = 4;

/**
 * The group of the line that writes this name in its gap (« — EF — », a CAD linetype with text): two strokes of one
 * group end on each side of the name, on its axis. The line names itself: no leader, no neighbour can say otherwise,
 * unless its dashes go on under the name, as those of a ceiling a label is printed across: then a leader that ends on
 * another pipe, away from the label (`led`), does.
 */
function gapGroup(block: LabelBlock, candidates: SegmentIndex, model: PageModel, led: LeaderHit | null): number | null {
  const { left, right } = besideName(block, candidates), after = new Set(right.map((id) => model.segmentGroup[id]));
  const both = [...new Set(left.map((id) => model.segmentGroup[id]))].filter((group) => after.has(group));
  if (both.length !== 1) return null;
  const [group] = both, { centre, height, angle, glyphs: [{ width }] } = block, cos = Math.cos(angle), sin = Math.sin(angle), edge = (width - height) / 2;
  if (!led || model.segmentGroup[led.id] === group || Math.hypot(led.tip.x - centre.x, led.tip.y - centre.y) < width / 2 + LED_AWAY_HEIGHTS * height) return group;
  const under = candidates.near(centre, width / 2).some((id) => {
    if (model.segmentGroup[id] !== group) return false;
    const { x0, y0, x1, y1 } = candidates.segments[id], ends = [{ x: x0, y: y0 }, { x: x1, y: y1 }];
    const along = ends.map(({ x, y }) => (x - centre.x) * cos + (y - centre.y) * sin);
    return ends.every(({ x, y }) => Math.abs((y - centre.y) * cos - (x - centre.x) * sin) <= height) && Math.min(...along) < edge && Math.max(...along) > -edge;
  });
  return under ? null : group;
}

type LeaderHit = LeaderTrace & { id: number; distance: number; ties?: LeaderHit[] };

/** Strokes this much farther from a leader's tip than the nearest one are reached alike (plot precision). */
export const TIP_PRECISION_PT = 0.1;

/**
 * The stroke a label's leaders land on: the nearest pipe ink at the tip of any of its traces, the first read when two
 * are as near. A trace whose nearest stroke at its tip is its own ink (a stroke of one of its own styles, none nearer)
 * loses to any other trace landing as near, within TIP_PRECISION_PT (TI-760): the edges of a dark symbol printed
 * beside a label start in its box and are traced as leaders, then end on the symbol's other edges at 0 pt, as near as
 * the label's own leader on its pipe, and were read first. Nearer than every other trace, it keeps the label (a dark
 * stroke takes no vote): a farther trace, often another pipe's stroke starting by the label, never takes it over.
 * A black leader's ink is never a pipe's.
 */
function landingHit(model: PageModel, candidates: SegmentIndex, traces: readonly LeaderTrace[]): LeaderHit | null {
  const landings: Array<{ hit: LeaderHit; own: boolean }> = [];
  for (const trace of traces) {
    let nearest: LeaderHit | null = null;
    let ownInk = Infinity;
    for (const id of candidates.near(trace.tip, LEADER_REACH_PT)) {
      const segment = model.segments[id];
      // Both indexes hold the original segments. A separate stroke of the same colour can still be the target.
      if (trace.segments.includes(segment)) continue;
      const distance = distanceToSegment(trace.tip, segment);
      if (distance > LEADER_REACH_PT) continue;
      if (trace.styles?.has(model.segmentStyle[id])) ownInk = Math.min(ownInk, distance);
      if (!nearest || distance < nearest.distance) nearest = { ...trace, id, distance };
    }
    if (nearest) landings.push({ hit: nearest, own: ownInk <= nearest.distance });
  }
  let first: LeaderHit | null = null;
  for (const { hit } of landings) if (!first || hit.distance < first.distance) first = hit;
  if (!first) return null;
  const ties = landings.filter(({ hit, own }) => !own && hit.distance <= first.distance + TIP_PRECISION_PT).map(({ hit }) => hit);
  const best = ties.reduce<LeaderHit | null>((kept, hit) => (!kept || hit.distance < kept.distance ? hit : kept), null);
  return { ...(best ?? first), ties };
}

/**
 * The actual band at a leader tip: parallel outlines/core of a single tint family, plus unresolved crossings. For the
 * label vote, `reached` holds the groups of that tint family (same layer, at an elbow in either direction) the tip
 * reaches as near as the landing stroke (TIP_PRECISION_PT), and `foreign` those of any other: a band's fill and outlines
 * are drawn over one another, and which of them a tip lands on is only the order of the drawing.
 */
function pipeBandAtTip(model: PageModel, candidates: SegmentIndex, hit: LeaderHit) {
  const first = model.segmentGroup[hit.id];
  const target = model.groups[first];
  const color = model.extraction.groups[model.segmentStyle[hit.id]].color;
  const angle = orientation(model.segments[hit.id]);
  const members = new Set([first]);
  const competing = new Set<number>();
  const reached = new Set([first]);
  const foreign = new Set<number>();
  for (const id of candidates.near(hit.tip, BAND_GAP_PT)) {
    const group = model.segmentGroup[id];
    if (group === first || hit.segments.includes(model.segments[id])) continue;
    const distance = distanceToSegment(hit.tip, model.segments[id]);
    if (distance > BAND_GAP_PT) continue;
    const otherColor = model.extraction.groups[model.segmentStyle[id]].color;
    const parallel = orientationGap(angle, orientation(model.segments[id])) <= 3 * Math.PI / 180;
    const family = model.groups[group].layer === target.layer
      && (otherColor === color || isTintOrShade(otherColor, color) || isTintOrShade(color, otherColor));
    const alike = distance <= hit.distance + TIP_PRECISION_PT; // indistinguishable tips at plot precision
    if (family && parallel) members.add(group);
    else if (alike) competing.add(group);
    if (alike) (family ? reached : foreign).add(group);
  }
  return { members, competing, reached, foreign };
}

/**
 * Label votes (keywords printed on the plan, TI-662 step 3): a colour group
 * the legend does not name, neither near-white, grey nor dark, whose strokes
 * lie at the end of the leaders of at least LABEL_VOTES.minimum labels naming
 * one network (80 % of its votes) takes that network. Plans whose legend omits
 * a network (chilled water « EG-A / EG-R » beside an air legend) are read this way.
 * The names a line writes in its own gaps (gapGroup) vote alike, a dark colour's too, or one held as a tint of the legend's.
 * A pipe is drawn as a band, its outline in one colour and its fill in a tint of it, and a leader may end on
 * the pipe drawn beside it: a group whose own votes fall under that agreement still takes the network more than
 * half of them name (3 votes at least, then: 2 agreeing votes classify it by themselves) when
 * - a colour of its tint family (a tint or a shade of its colour, or the colour it is a tint or a shade of;
 *   another width of its own colour is no tint) has that network by its own votes, at least
 *   LABEL_FAMILY.provenVotes of them for that network,
 * - no colour of the family has another network by its own votes (one outline colour would border pipes of
 *   two networks: it stays « à revoir », however many votes the first one has), and
 * - the votes of the group and of its whole family, counted together, reach the agreement for that network.
 * A pen that draws the rooms and their furniture (buildingPens) takes no vote but that of a name in its own gaps.
 * A group with a single vote of its own, or none, is never classified by its family; near-white, grey and dark
 * groups get no vote, so they never are either.
 */
export function classifyByLabels(model: PageModel, classes: readonly GroupClass[], labels: readonly LabelBlock[],
  correspondences?: ReadonlyMap<string, VectorClass>) {
  // Page titles, areas and dimensions need no colour vote or leader index.
  if (!labels.length) return { classes: [...classes], labels: [], tintHeldLabels: [] };
  const width = Math.max(model.extraction.width, 1);
  const leaders = darkLeaderIndex(model, classes, width, correspondences);
  // Prefer neutral strokes anchored at the label of an unlisted fluid when present.
  const neutralLeaders = labels.some((block) => block.label.unlistedFluid)
    ? darkLeaderIndex(model, classes, width, correspondences, true) : null;
  // A leader lands on the closest visible pipe, including a pipe already named by the legend.
  // Looking only at unclassified colours would redirect a drain's labels onto its neighbour.
  const pipeInk = model.extraction.groups.map((key) => !isGrey(key.color));
  const candidates = new SegmentIndex(model.segments, width, undefined,
    id => pipeInk[model.segmentStyle[id]] && !model.segmentNearWhite[id]);
  const votes = new Map<number, Map<NetworkCode, number>>();
  const unlisted = new Map<number, Set<LabelBlock>>();
  const ambiguous = new Set<number>();
  /** Per group, the network of each label anchored on its band, one entry per label (the rules weigh them, TI-704). */
  const printedNetworks = new Map<number, NetworkCode[]>();
  const targets = new Map<LabelBlock, NonNullable<LabelBlock["unlistedTarget"]>>();
  const heldLabels = new Set<LabelBlock>();
  // Of them, those held only because their leader's tip touches a detached tint, with that tip (TI-788).
  const tintHeld = new Map<LabelBlock, LeaderHit["tip"]>();
  const heldGroups = heldLegendGroups(model, classes, correspondences), building = buildingPens(model);
  // The strokes of the networks read, by network, where a layer is marked (« EU existant »): its label may be theirs.
  let measured: SegmentIndex | undefined;
  /** Whether one of them is nearer to a leader's tip than the marked stroke it ends on, or on the same route: a new pipe may follow the one it replaces. */
  const laidThere = ({ tip, distance, id: marked }: LeaderHit, network: NetworkCode) => {
    measured ??= new SegmentIndex(model.segments, width, undefined, (id) => isMeasuredNetwork(classes[model.segmentGroup[id]]) && !model.segmentNearWhite[id]);
    return measured.near(tip, distance + ON_LINE_PT).some((id) => {
      const read = classes[model.segmentGroup[id]].class as NetworkCode;
      const across = distanceToSegment(tip, model.segments[id]), along = orientationGap(orientation(model.segments[id]), orientation(model.segments[marked])) <= ANGLE_SPAN;
      return commonNetwork([read, network]) === read && (across < distance || (along && across <= distance + ON_LINE_PT));
    });
  };
  /** A mark takes the label that ends on it. A layer's, drawn among the networks to lay, only that of its own network, where none of these takes it. */
  const markTakes = (group: number, hit: LeaderHit, network: NetworkCode | null) => model.groups[group].layer === null || network === null
    || (heldNetworkFits(classes[group], network) && !laidThere(hit, network));
  const bandOf = (block: LabelBlock) => (at: LeaderHit) => (at.distance <= BAND_GAP_PT && !block.superposed ? pipeBandAtTip(model, candidates, at) : null);
  const landings = new Map(labels.map((block) => {
    const neutralTraces = block.label.unlistedFluid && neutralLeaders ? traceLeaderTips(block, neutralLeaders, "group") : [];
    return [block, landingHit(model, candidates, neutralTraces.length > 0 ? neutralTraces : traceLeaderTips(block, leaders, "group"))] as const;
  }));
  const fluidBands = soleFluidBands(model, [...landings], (block, at) => bandOf(block)(at));
  // A label written on a line of its own black ink names that line: the strokes that start beside it, a house's connection
  // or a dimension, lead to the coloured edge of a ditch as well as to a pipe.
  const onBlack = new Set([...labelledLines(model, classes, labels).labels].filter((block) => !isPen(inkOf(block))));
  // Network labels first: a tie of a fluid's leader weighs the labels anchored on each band (classify.ts strayLeaderLanding).
  [...labels.filter((block) => !block.label.unlistedFluid), ...labels.filter((block) => block.label.unlistedFluid)].forEach((block) => {
    const { network, unlistedFluid } = block.label, hit = landings.get(block) ?? null, bandAt = bandOf(block);
    if ((!network && !unlistedFluid) || onBlack.has(block)) return;
    const vote = (member: number, voted: NetworkCode, inGap = false) => {
      if (model.groups[member].layer !== null || classes[member].class !== null || classes[member].candidates.length > 0
        || (!inGap && (building.has(member) || classes[member].legendReview || isDark(model.groups[member].key.color)))) return;
      const tally = votes.get(member) ?? new Map<NetworkCode, number>();
      tally.set(voted, (tally.get(voted) ?? 0) + 1);
      votes.set(member, tally);
    };
    const named = network && !unlistedFluid ? gapGroup(block, candidates, model, hit) : null;
    // A colour held because it is only a tint of the legend's is named by its own line; an excluded one stays excluded.
    if (network && named !== null && heldGroups.get(named) !== "non_project") {
      printedNetworks.set(named, [...(printedNetworks.get(named) ?? []), network]);
      vote(named, network, true);
      return;
    }
    const best = hit && unlistedFluid ? strayLeaderLanding(model, classes, hit.ties ?? [], bandAt, printedNetworks, fluidBands.get(unlistedFluid)) ?? hit : hit;
    if (!best) {
      if (pointsAtHeldInlineStroke(block, candidates, model, classes, heldGroups, correspondences)) heldLabels.add(block);
      return;
    }
    const group = model.segmentGroup[best.id];
    const held = heldGroups.get(group);
    if (held === "non_project" && markTakes(group, best, network)) {
      heldLabels.add(block);
      return;
    }
    // A leader clearly pointing at held ink cannot supply the dimensions of another pipe. Its network name
    // can still corroborate other compatible strokes of its band through the ordinary voting rules.
    if (held === "detached_tint" && best.distance <= DIRECT_TINT_LABEL_DISTANCE_PT) {
      heldLabels.add(block);
      if (network && !unlistedFluid && block.label.dn !== null) tintHeld.set(block, best.tip);
    }
    const band = bandAt(best);
    if (unlistedFluid) {
      if (!band || block.label.dn === null) return;
      const members = new Set([...band.members, ...band.competing]);
      for (const member of members) {
        if (band.competing.size > 0) {
          // At a crossing an existing legend keeps its authority. Unnamed groups wait for a mapping.
          if (classes[member].class !== null || classes[member].candidates.length > 0) continue;
          ambiguous.add(member);
        }
        const held = unlisted.get(member) ?? new Set<LabelBlock>();
        held.add(block);
        unlisted.set(member, held);
      }
      if (band.competing.size === 0) targets.set(block, { tip: best.tip, groups: [...band.members], ...(best.id !== hit?.id ? { retargeted: true as const } : {}) });
      return;
    }
    if (!network) return;
    if (band && band.competing.size === 0) {
      for (const member of band.members) {
        printedNetworks.set(member, [...(printedNetworks.get(member) ?? []), network]);
      }
    }
    // The landing stroke's group takes the label's vote, and so does each other group of its tint family the tip reaches
    // alike, when no other family's stroke is reached as near (TI-760: which of a band's strokes drawn over one another
    // a tip lands on is only the order of the drawing); never a pale one (no tint inherits a network, D34). A group a
    // legend or layer names, one with legend candidates and a dark one take none: a dark coloured stroke can be a
    // physical target, but does not gain a traditional colour vote.
    const voters = band && band.foreign.size === 0
      ? [group, ...[...band.reached].filter((member) => member !== group && !isPaleColor(model.groups[member].key.color))]
      : [group];
    for (const member of voters) vote(member, network);
  });
  const voted = new Map<number, NetworkCode>();
  for (const [group, tally] of votes) {
    const { network, count, total } = leadingVote(tally);
    if (total >= LABEL_VOTES.minimum && count / total >= LABEL_VOTES.agreement) voted.set(group, network);
  }
  // Tint families: the groups voted on whose colour is a tint or a shade of the group's, or the other way round.
  const colorOf = (group: number) => model.groups[group].key.color;
  const familyOf = (group: number) => [...votes.keys()].filter((other) => other !== group
    && (isTintOrShade(colorOf(other), colorOf(group)) || isTintOrShade(colorOf(group), colorOf(other))));
  const byFamily = new Map<number, NetworkCode>();
  for (const [group, tally] of votes) {
    if (voted.has(group)) continue;
    const own = leadingVote(tally);
    if (own.total < LABEL_VOTES.minimum || 2 * own.count <= own.total) continue;
    const family = familyOf(group);
    if (!family.some((other) => voted.get(other) === own.network && leadingVote(votes.get(other) as Map<NetworkCode, number>).count >= LABEL_FAMILY.provenVotes)) continue;
    if (family.some((other) => voted.has(other) && voted.get(other) !== own.network)) continue;
    let total = 0, agreeing = 0;
    for (const member of [group, ...family]) {
      for (const [network, count] of votes.get(member) as Map<NetworkCode, number>) {
        total += count;
        if (network === own.network) agreeing += count;
      }
    }
    if (agreeing / total >= LABEL_VOTES.agreement) byFamily.set(group, own.network);
  }
  const fluidsOf = (blocks: ReadonlySet<LabelBlock>) => new Set([...blocks].map((block) => block.label.unlistedFluid));
  const mappedLabels = labels.filter((block) => !heldLabels.has(block)).map((block) => {
    const target = targets.get(block);
    if (!target) return block;
    const mappings = new Set<NetworkCode>();
    for (const group of target.groups) {
      const chosen = correspondences?.get(model.groups[group].id) ?? null;
      if (isNetworkClass(chosen) && fluidsOf(unlisted.get(group)!).size === 1) mappings.add(chosen);
    }
    const network = mappings.size === 1 ? [...mappings][0] : null;
    return { ...block, label: { ...block.label, network }, unlistedTarget: target };
  });
  const assigned = classes.map((entry, group): GroupClass => {
    if (entry.legendReview && !voted.has(group)) return entry;
    const held = unlisted.get(group);
    if (held) {
      const sizes = new Set([...held].flatMap(({ label }) => label.dn === null ? [] : [printedSize(label.dn, label.notation)]));
      const fluids = fluidsOf(held);
      const named = new Set(printedNetworks.get(group));
      if (isMeasuredNetwork(entry)) named.add(entry.class);
      for (const candidate of entry.candidates) named.add(candidate);
      const shared = named.size > 0 || fluids.size > 1;
      // A CAD style may be reused on separate pipes. The attached labels then decide each component.
      return { class: null, source: "label", confidence: null, candidates: [...named], sharedLabelStyle: shared || undefined,
        proposal: `${ambiguous.has(group) || shared ? "Rappels à vérifier" : "Réseau à rattacher"} : ${[...fluids, ...sizes, ...named].join(" · ")}` };
    }
    const network = voted.get(group) ?? byFamily.get(group);
    if (network !== undefined) return { class: network, source: "label", confidence: null, candidates: [] };
    const direct = printedNetworks.get(group);
    return direct && entry.class === null && entry.candidates.length === 0 ? { ...entry, labelNetworks: [...direct] } : entry;
  });
  // A label held at a detached tint stays out of the votes and the classes. When the tint is drawn inside a pipe of the
  // label's own network, the measure may still size that pipe from it (run-labels.ts attachLabels, TI-788).
  const tintHeldLabels = [...tintHeld].map(([block, tip]): LabelBlock => ({ ...block, heldTint: { tip } }));
  return { classes: assigned, labels: mappedLabels, tintHeldLabels };
}
