import { NETWORK_DIAMETER_TABLE_VERSION } from "@/lib/takeoff/rules/network-diameters";
import { REGISTRATION_VERSION } from "@/lib/takeoff/rules/registration";
import { AREA_PRINTED_RULE_VERSION, ROOM_RULES_VERSION } from "@/lib/takeoff/rules/rooms";
import type { TakeoffRuleCode, TakeoffRuleId, TakeoffRuleResult } from "@/lib/takeoff/rules/types";
import { ZONE_COVERAGE_VERSION, ZONE_OVERLAP_VERSION } from "@/lib/takeoff/rules/zone-overlap";

// The version each fixed rule's results carry (TAKEOFF_RULE_VERSIONS), a result built with it, and the results
// recorded per line. A rule versioned by a plain number here bumps it here when what it requires changes:
// scale_dimension (scaleDimension, evaluate.ts), non_observable (nonObservable, evaluate.ts) and plan_revision
// (zone-overlap-rule.ts, its warning in plan-revisions.ts). The other entries take named constants from the modules
// that hold their thresholds or reference tables (network-diameters.ts, zone-overlap.ts, registration.ts, rooms.ts).

export const TAKEOFF_RULE_VERSIONS: Record<TakeoffRuleId, number> = {
  dn_network: NETWORK_DIAMETER_TABLE_VERSION,
  zone_overlap: ZONE_OVERLAP_VERSION * 100 + REGISTRATION_VERSION,
  zone_coverage: ZONE_COVERAGE_VERSION * 100 + REGISTRATION_VERSION,
  plan_revision: 1,
  // 2 (TI-686 D9): V needs a coded reason and what was checked; a new version reopens every earlier V without them.
  scale_dimension: 2,
  area_printed: AREA_PRINTED_RULE_VERSION,
  room_overlap: ROOM_RULES_VERSION,
  closed_box: ROOM_RULES_VERSION,
  non_observable: 1,
};

export function result(rule: TakeoffRuleId, status: "pass" | "fail", code: TakeoffRuleCode, reason: string, details?: TakeoffRuleResult["details"],
  acceptable = true): TakeoffRuleResult {
  return { rule, status, code, version: TAKEOFF_RULE_VERSIONS[rule], acceptable, reason, ...(details ? { details } : {}) };
}

export function push(results: Map<string, TakeoffRuleResult[]>, id: string, entry: TakeoffRuleResult) {
  const list = results.get(id);
  if (list) list.push(entry);
  else results.set(id, [entry]);
}
