import type { PlanAnchor } from "./plan-reading-provenance";
import { readLevelLabels, takeoffLevelLabelRank } from "./level-altitudes";
import type { PlanReadingChoices } from "./plan-reading-choices";
import type { TakeoffObjective } from "./preparation";
import type { HandAnalysisPlan } from "./hand-analysis-contracts";

import type { TakeoffRequestActivity } from "./request-activity-contracts";

export type HeldReading = { reason: TakeoffRequestActivity["reason"]; action: NonNullable<TakeoffRequestActivity["action"]> };

export type PlanAttempt = {
  stage?: string;
  recovery?: import("./reading-recovery").ReadingRecovery;
  id: string;
  anchor?: PlanAnchor | null;
  versionId: string | null;
  requestId: string | null;
  listRevisionId: string | null;
  createdAt: string;
  endedAt: string | null;
  state: "succeeded" | "running" | "failed" | "canceled" | "hand";
  reason: string | null;
  revision: number | null;
  objective: TakeoffObjective;
  sendAction: "send" | "redistribute" | null;
  itemLabels: string[];
  choices: PlanReadingChoices | null;
  pages: number[];
};
export type ReadingProposal = {
  jobId: string;
  id: string;
  itemId: string;
  label: string;
  quantity: number | null;
  unit: string | null;
  pages: number[];
};
export type PlanSheetRow = {
  id: string;
  key: string;
  name: string;
  location?: string | null;
  pages: number[];
  pageCount: number | null;
  confirmed: boolean;
  uncertainCoverage?: boolean;
  attempts: PlanAttempt[];
  pending: number | null;
  hand: HandAnalysisPlan | null;
  proposals: ReadingProposal[];
};
export type PlanSheet = {
  outlineRequestId?: string;
  held?: HeldReading & { requestId: string };
  planSetId: string | null;
  revision: number | null;
  objective: TakeoffObjective;
  predecessor: string | null;
  items: { id: string; label: string }[];
  listRevisionId: string | null;
  /** Only compare marks produced by effective readings from the same request. */
  automaticChecks?: { tag: string; reasons: string[]; sources: string[] }[];
  /** Existing readings remain reviewable even when ordering another reading on a list is disabled. */
  reviewList?: { revisionId: string; items: { id: string; label: string }[] };
  rows: PlanSheetRow[];
  marker: string | null;
  tokenCeiling: number;
  canPrepare: boolean;
  handOffered: boolean;
  /** Whether the company has « Compter les objets ». */
  objectsOffered: boolean;
};

export function planReadingState(attempts: readonly PlanAttempt[]) {
  const automated = attempts.filter((a) => a.state !== "hand");
  const when = (a: PlanAttempt) => Date.parse(a.endedAt ?? a.createdAt);
  const successful = automated.filter((a) => a.state === "succeeded");
  const effective = successful.reduce<PlanAttempt | undefined>(
    (latest, a) => (!latest || when(a) > when(latest) ? a : latest),
    undefined,
  );
  const failures = automated
    .filter((a) => a.state === "failed" && (!effective || when(a) >= when(effective)))
    .sort((a, b) => when(b) - when(a));
  return {
    effective,
    failures,
    running: automated.some((a) => a.state === "running"),
    attempted: automated.length > 0,
  };
}

function fileZones(name: string) {
  return Array.from(name.matchAll(/(?:^|[^\p{L}\d])Z(?:one)?[\s_-]*(\d+)/giu), (match) => match[1]);
}

export function planSheetOrder(name: string, level: string | null | undefined, zone?: string | null) {
  const label = readLevelLabels(level ?? "")[0] ?? readLevelLabels(name.replaceAll("_", " "))[0];
  const value = zone?.trim() || fileZones(name)[0];
  return {
    rank: label ? takeoffLevelLabelRank(label.level) : null,
    zone: value ? (/^(?:z(?:one)?[\s_-]*)?(\d+)$/iu.exec(value)?.[1] ?? value) : null,
  };
}

/** A file covering several floors or zones cannot be identified by the first of them. */
export function planSheetLocation(name: string, assignments: { building: string; level: string; zone: string | null }[],
  identity?: { building: string | null; level: string | null } | null) {
  const [first] = assignments;
  if (assignments.some((a) => a.level !== first.level || a.building !== first.building || a.zone !== first.zone)) return null;
  const levels = readLevelLabels(name.replaceAll("_", " "));
  const level = first?.level.trim() || identity?.level?.trim() || (levels.length === 1 ? levels[0].level : null);
  if (!level) return null;
  const zones = fileZones(name);
  const zone = first?.zone?.trim() || (zones.length === 1 ? zones[0] : null);
  const number = zone && /^(?:z(?:one)?[\s_-]*)?(\d+)$/iu.exec(zone)?.[1];
  return [(first?.building ?? identity?.building)?.trim(), level, number ? `Zone ${number}` : zone].filter(Boolean).join(" · ");
}

export function comparePlanOrder(a: { rank: number; zone: string | null; index: number }, b: typeof a) {
  return (
    a.rank - b.rank ||
    Number(!a.zone) - Number(!b.zone) ||
    (a.zone ?? "").localeCompare(b.zone ?? "", "fr", { numeric: true }) ||
    a.index - b.index
  );
}
