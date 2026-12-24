import type { EstimateApprovalChangesSinceLastCycle, EstimateApprovalSummary } from "@/lib/estimates/approval-types";
import { plural } from "@/lib/text/plural";

import { ChangesSummarySection } from "./ChangesSummarySection";
import { APPROVAL_SECTION_CLASS, formatDateTime } from "./shared";

type ActiveCycle = NonNullable<EstimateApprovalSummary["activeCycle"]>;

export function EstimateApprovalActiveCycleSection({
  activeCycle,
  changesSinceLastCycle,
}: Readonly<{
  activeCycle: ActiveCycle | null;
  changesSinceLastCycle: EstimateApprovalChangesSinceLastCycle | null;
}>) {
  if (!activeCycle) {
    return null;
  }

  return (
    <section className={APPROVAL_SECTION_CLASS}>
      <h3 className="text-sm font-semibold text-foreground">Cycle {activeCycle.cycleNumber} en revue</h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Demande ouverte le {formatDateTime(activeCycle.requestedAt)}
        {activeCycle.requesterName ? ` par ${activeCycle.requesterName}` : ""}
        {" · "}{plural(activeCycle.pendingApprovalCount, "règle")} en attente
      </p>
      {activeCycle.assignedReviewer ? (
        <p className="mt-4 break-words text-sm text-foreground-secondary">
          Validateur assigné :{" "}
          <span className="font-medium text-foreground">
            {activeCycle.assignedReviewer.fullName}
          </span>
          {activeCycle.assignedReviewer.workEmail &&
          activeCycle.assignedReviewer.workEmail !== activeCycle.assignedReviewer.fullName
            ? ` (${activeCycle.assignedReviewer.workEmail})`
            : ""}
        </p>
      ) : null}
      {activeCycle.submissionMessage ? (
        <div className="mt-4">
          <p className="typo-meta">Message de contexte</p>
          <p className="mt-1 whitespace-pre-line break-words text-sm text-foreground-secondary">
            {activeCycle.submissionMessage}
          </p>
        </div>
      ) : null}
      <ChangesSummarySection changes={changesSinceLastCycle} />
    </section>
  );
}
