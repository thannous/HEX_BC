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
