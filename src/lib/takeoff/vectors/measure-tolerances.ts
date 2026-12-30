// Tolerances of the network measure, in sheet points (the angles in radians; measure.ts describes how each is used).
// Changing one changes the stored measures: it moves MEASURE_RULE_VERSION (measure.ts) and VECTOR_READING_VERSION
// (pipeline.ts). Readers outside the measure: BAND_MAX_PT sets the minimum common length of the zone rules
// (rules/zone-overlap.ts minCommonLength: ZONE_OVERLAP_VERSION, ZONE_COVERAGE_VERSION and plan_revision,
// rule-results.ts), the smallest drawing frame, also read for the local scales (drawing-frames.ts, scale-regions.ts:
// SCALE_RULE_VERSION, scale.ts), and, with RUN_GAP_PT, the fragments and twins of doubts.ts (confidence-doubts.ts);
// LEADER_REACH_PT and BAND_GAP_PT the label votes (label-votes.ts: VECTOR_READING_VERSION, pipeline.ts); LEADER_REACH_PT
// the group evidence (group-evidence.ts).

export const BAND_GAP_PT = 2.5;
export const BAND_MAX_PT = 7;
export const RUN_GAP_PT = 1;
export const JOIN_PT = 3;
/** A leader's end lies within this distance of the centreline of the pipe it names (arrowhead and half band). */
export const LEADER_REACH_PT = 8;
/** Two disagreeing labels closer than this along their run are at the same place: no cut between them (« conflict »). */
export const LABEL_CUT_MIN_PT = BAND_MAX_PT;
export const ANGLE_STEP = (0.5 * Math.PI) / 180;
export const ANGLE_SPAN = (3 * Math.PI) / 180;
