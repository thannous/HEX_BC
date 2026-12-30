import type { NetworkCode } from "@/lib/takeoff/trade-keys";
import { isNetworkClass, type GroupClass } from "@/lib/takeoff/vectors/classify";
import type { SegmentIndex } from "@/lib/takeoff/vectors/geometry";
import { inlineLabelStrokes, type LabelBlock } from "@/lib/takeoff/vectors/labels";
import { commonNetwork, type LegendReviewReason } from "@/lib/takeoff/vectors/legend";
import type { PageModel } from "@/lib/takeoff/vectors/page-model";
import { ON_LINE_PT } from "@/lib/takeoff/vectors/pipe-edges";
import type { VectorClass } from "@/lib/takeoff/vectors/vocabulary";

/** A detached tint can claim a label's position when the label actually touches its ink. */
export const DIRECT_TINT_LABEL_DISTANCE_PT = 0.1;

export function heldLegendGroups(model: PageModel, classes: readonly GroupClass[], correspondences?: ReadonlyMap<string, VectorClass>) {
  return new Map(classes.flatMap((entry, group) => entry.legendReview
    && !isNetworkClass(correspondences?.get(model.groups[group].id) ?? null) ? [[group, entry.legendReview] as const] : []));
}

/** Whether a held group may be the pipe a label of this network names: a mark that names another network, or none, is not. */
export function heldNetworkFits(entry: GroupClass, network: NetworkCode) {
  return (entry.legendReviewNetworks ?? []).some((candidate) => {
    const common = commonNetwork([candidate, network]);
    return common === candidate || common === network;
  });
}

/** A legend exclusion competes with measured ink for an inline label's position. A tie leaves its size for review. */
export function pointsAtHeldInlineStroke(block: LabelBlock, index: SegmentIndex, model: PageModel, classes: readonly GroupClass[],
  heldGroups: ReadonlyMap<number, LegendReviewReason>, correspondences?: ReadonlyMap<string, VectorClass>) {
  const { network } = block.label;
  if (!network || heldGroups.size === 0) return false;
  let nearestProject = Infinity, nearestHeld = Infinity;
  for (const { id, distance } of inlineLabelStrokes(block, index)) {
    const group = model.segmentGroup[id];
    const entry = classes[group];
    const held = heldGroups.get(group);
    if (held) {
      if (heldNetworkFits(entry, network) && (held === "non_project" || distance <= DIRECT_TINT_LABEL_DISTANCE_PT)) {
        // On the route of the pipe its layer sets aside, the label is that of the new one.
        nearestHeld = Math.min(nearestHeld, model.groups[group].layer === null ? distance : distance + ON_LINE_PT);
      }
      continue;
    }
    const assigned = correspondences?.get(model.groups[group].id) ?? entry.class;
    if (entry.candidates.includes(network) || (isNetworkClass(assigned) && commonNetwork([assigned, network]) === assigned)) {
      nearestProject = Math.min(nearestProject, distance);
    }
  }
  return Number.isFinite(nearestHeld) && nearestHeld <= nearestProject;
}
