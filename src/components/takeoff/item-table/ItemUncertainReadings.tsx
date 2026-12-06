import Link from "next/link";
import type { ReactNode } from "react";

import type { ItemTableResponseLine } from "@/lib/takeoff/item-table-contracts";
import { formatItemCount } from "@/lib/takeoff/item-table-labels";
import { describeItemUncertainty } from "@/lib/takeoff/item-uncertainty";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";

import { CellDisclosure } from "./CellDisclosure";

/** The uncertain plans of a line behind one chevron, after the words that lead it on their line (the line's state). */
export function ItemUncertainReadings({ line, projectId, planKey, query, canReview, lead }: {
  line: ItemTableResponseLine;
  projectId: string;
  planKey: string | null;
  query: URLSearchParams;
  canReview: boolean;
  lead: ReactNode;
}) {
  const plans = line.readings.filter((reading) => reading.answer?.outcome === "uncertain" && (!planKey || reading.planKey === planKey));
  if (!plans.length) return lead;

  const summary = (reading: (typeof plans)[number]) => {
    const answer = reading.answer!;
    const canResolve = canReview && !reading.sent && reading.decision?.kind !== "set_aside";
    const next = describeItemUncertainty(answer, line.expectedUnit, canResolve);
    if (next.action === "unavailable") return planKey ? null : <p>{next.obstacle}</p>;
    const href = takeoffItemDetailHref({ projectId,
      itemId: line.itemId, planKey: reading.planKey, jobId: answer.jobId, page: next.page, from: query });
    const description = next.candidate ?? (planKey ? null : next.obstacle);
    return (
      <div className="space-y-1">
        {description && <p className="break-words">{description}</p>}
        <Link className="font-medium underline underline-offset-2" prefetch={false} href={href}>{next.label}</Link>
      </div>
    );
  };

  // One plan in a plan's scope, every uncertain plan otherwise: behind one chevron so the closed row stays one line.
  const own = planKey ? summary(plans[0]) : null;
  if (planKey && !own) return lead;
  return (
    <CellDisclosure summary={formatItemCount(plans.length, "plan", "plans")} lead={lead}
      label={formatItemCount(plans.length, "plan incertain", "plans incertains")}>
      {planKey ? own : (
        <ul className="space-y-2">
          {plans.map((reading) => (
            <li key={reading.planKey}>
              <p className="font-medium text-foreground">{reading.planName}</p>
              {summary(reading)}
            </li>
          ))}
        </ul>
      )}
    </CellDisclosure>
  );
}
