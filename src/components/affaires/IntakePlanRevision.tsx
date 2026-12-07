import Link from "next/link";

import { formatIntakePlanRevisionNotice, type IntakePlanRevisionImpact, type IntakePlanRevisionNotice } from "@/lib/affaires/intake-plan-revisions";
import { takeoffItemDetailHref } from "@/lib/takeoff/review-href";
import { cn } from "@/lib/utils";
import { PlanRevisionComparison } from "./PlanRevisionComparison";

export function IntakePlanRevision({ projectId, documentId, name, notice, canManage = false, impacts, className }: {
  projectId: string;
  documentId: string;
  name: string;
  notice: IntakePlanRevisionNotice;
  impacts?: readonly IntakePlanRevisionImpact[];
  canManage?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("space-y-1 text-xs", className)}>
      <p className="font-medium text-warning">{formatIntakePlanRevisionNotice(notice)}</p>
      <PlanRevisionComparison canManage={canManage} projectId={projectId} documentId={documentId} name={name} notice={notice} impacts={impacts} />
      {impacts?.length ? (
        <details>
          <summary className="cursor-pointer font-medium">
            {impacts.length === 1 ? "1 poste à revérifier" : `${impacts.length} postes à revérifier`}
          </summary>
          <ul className="mt-1 space-y-1 pl-4">
            {impacts.map(({ itemId, label, jobId, answerId, documentId, revision, page }) => (
              <li key={itemId}>
                <Link
                  href={takeoffItemDetailHref({ projectId, itemId, answerId, jobId, planKey: documentId, page }) + "#poste-detail-preuve"}
                  className="underline underline-offset-2"
                >
                  {label} · indice {revision}, p. {page}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}
