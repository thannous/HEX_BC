import type { PlanAnchor } from "./plan-reading-provenance";
import { readLevelLabels, takeoffLevelLabelRank } from "./level-altitudes";
import type { PlanReadingChoices } from "./plan-reading-choices";
import type { TakeoffObjective } from "./preparation";
import type { HandAnalysisPlan } from "./hand-analysis-contracts";

import type { TakeoffRequestActivity } from "./request-activity-contracts";

export type HeldReading = { reason: TakeoffRequestActivity["reason"]; action: NonNullable<TakeoffRequestActivity["action"]> };

export type PlanAttempt = {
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
  held?: HeldReading & { requestId: string };
  planSetId: string | null;
  revision: number | null;
  objective: TakeoffObjective;
  predecessor: string | null;
  items: { id: string; label: string }[];
  listRevisionId: string | null;
  rows: PlanSheetRow[];
  marker: string | null;
  tokenCeiling: number;
  canPrepare: boolean;
  handOffered: boolean;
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

export function planSheetOrder(name: string, level: string | null | undefined, zone?: string | null) {
  const label = readLevelLabels(level ?? "")[0] ?? readLevelLabels(name.replaceAll("_", " "))[0];
  const value = zone?.trim() || /(?:^|[^\p{L}\d])Z(?:one)?[\s_-]*(\d+)/iu.exec(name)?.[1];
  return {
    rank: label ? takeoffLevelLabelRank(label.level) : null,
    zone: value ? (/^(?:z(?:one)?[\s_-]*)?(\d+)$/iu.exec(value)?.[1] ?? value) : null,
  };
}

export function comparePlanOrder(a: { rank: number; zone: string | null; index: number }, b: typeof a) {
  return (
    a.rank - b.rank ||
    Number(!a.zone) - Number(!b.zone) ||
    (a.zone ?? "").localeCompare(b.zone ?? "", "fr", { numeric: true }) ||
    a.index - b.index
  );
}
