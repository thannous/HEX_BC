"use client";

import Link from "next/link";
import useSWR from "swr";
import { readEstimateOutlineAction } from "@/app/dashboard/affaires/_actions/takeoff-estimate-outline";

import {
  describeTakeoffRequestActivityCoverage,
  describeTakeoffRequestUnitState,
  reviewableTakeoffRequestUnits,
} from "@/lib/takeoff/request-activity";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";
import { plural } from "@/lib/text/plural";

import { useTakeoffRequestActivity } from "./useTakeoffRequestActivity";
import "./review/takeoff-review-register.css";

/**
 * Above the review of one plan: the other plans of the same launch request, which ones are still missing, and the way to
 * the previous and next plan read (in the recorded order). Read again while the others are read; a plan that arrives
 * meanwhile adds its link without moving the focus, the selection or what the member is typing. Nothing for an analysis
 * without a request, for lot 2's grouped analysis or for a request of one plan.
 */
export function TakeoffRequestPlansNav({ projectId, jobId, viewerKey }: { projectId: string; jobId: string; viewerKey: string }) {
  const { data } = useTakeoffRequestActivity({ viewerKey, projectId, view: "job", target: jobId, poll: true, ownRequestOnly: true });
  const request = data?.current ?? null;
  const units = request?.units;
  const { data: family, isLoading } = useSWR(request?.order === "free" && units?.format === "per_plan" &&
    (request.intent === "reread_plans" || units.units.some(u => u.state === "failed"))
    ? ["review-plan-retries", viewerKey, projectId, jobId] : null, async () => {
    const result = await readEstimateOutlineAction(projectId, { kind: "job", id: jobId }, viewerKey);
    return result.ok ? result.data.reviewedPlans : [];
  });
  if (isLoading) return null;
  const successful = new Map(family?.map(plan => [plan.file, plan]));
  if (units?.format === "per_plan" && family && family.some(plan => plan.job === jobId) &&
      (family.length > units.units.length || units.units.some(unit => unit.state !== "succeeded" &&
        unit.planFileId && successful.has(unit.planFileId)))) {
    const missing = units.units.filter(unit => unit.state !== "succeeded" && (!unit.planFileId || !successful.has(unit.planFileId)));
    return <nav aria-label="Plans de cette analyse" className="review-plans-nav" data-testid="takeoff-request-plans-nav">
      <div className="review-plans-nav-row">
        <p className="font-semibold">{plural(family.length, "plan lu", "plans lus")}</p>
        <ol className="flex flex-wrap gap-4">
          {family.map(plan => <li key={plan.job}>
            {plan.job === jobId ? <span aria-current="page">{plan.name}</span> :
              <Link className="journey-text-action" href={takeoffReviewHref({ projectId, jobId: plan.job, versionId: plan.version })}>
                Revoir {plan.name}
              </Link>}
          </li>)}
        </ol>
      </div>
      {missing.length > 0 && <p className="review-note">En attente · {missing.map(unit => unit.name).join(", ")}</p>}
    </nav>;
  }
  if (!request || !units || units.format !== "per_plan" || units.units.length < 2) return null;

  const jobs = new Map(request.jobs.map((job) => [job.jobId, job]));
  const here = units.units.find((unit) => unit.jobId === jobId) ?? null;
  const readable = reviewableTakeoffRequestUnits(request);
  const position = readable.findIndex((unit) => unit.jobId === jobId);
  const previous = position > 0 ? readable[position - 1] : null;
  const next = position >= 0 ? readable[position + 1] ?? null : readable[0] ?? null;
  const missing = units.units.filter((unit) => unit.state !== "succeeded");
  const href = (unit: (typeof readable)[number]) =>
    takeoffReviewHref({ projectId, jobId: unit.jobId, versionId: jobs.get(unit.jobId)?.estimateVersionId ?? null });

  return (
    // A quiet strip under the header, on hairlines: where this plan sits among the request's, not a card of its own.
    <nav aria-label="Plans de cette analyse" className="review-plans-nav" data-testid="takeoff-request-plans-nav">
      <div className="review-plans-nav-row">
        <p className="font-semibold text-foreground">
          {here ? `Plan ${here.ordinal} sur ${units.coverage.expected} de cette analyse` : "Plans de cette analyse"}
          <span className="ml-2 font-normal text-muted-foreground" role="status">{describeTakeoffRequestActivityCoverage(request)}</span>
        </p>
        <ol className="flex min-w-0 flex-wrap gap-x-4 gap-y-1">
          {units.units.map((unit) => {
            const isHere = unit.jobId === jobId;
            const canOpen = !isHere && readable.some((entry) => entry.jobId === unit.jobId);
            return (
              <li key={unit.key} className="min-w-0 [overflow-wrap:anywhere]">
                {isHere ? (
                  <span aria-current="page" className="font-semibold text-foreground">{unit.name}</span>
                ) : canOpen ? (
                  <Link href={href(unit)} className="journey-text-action">Revoir {unit.name}</Link>
                ) : (
                  <span className="text-muted-foreground">{unit.name} · {describeTakeoffRequestUnitState(unit, jobs.get(unit.jobId) ?? null)}</span>
                )}
              </li>
            );
          })}
        </ol>
        {previous || next ? (
          <div className="review-plans-nav-steps">
            {previous ? <Link href={href(previous)} className="journey-text-action">Plan précédent : {previous.name}</Link> : null}
            {next ? <Link href={href(next)} className="journey-text-action">Plan suivant : {next.name}</Link> : null}
          </div>
        ) : null}
      </div>
      {missing.length > 0 ? (
        <p className="review-note" data-testid="takeoff-request-plans-missing">
          {missing.length > 1 ? "Plans encore manquants" : "Plan encore manquant"} :{" "}
          {missing.map((unit) => `${unit.name} (${describeTakeoffRequestUnitState(unit, jobs.get(unit.jobId) ?? null).toLowerCase()})`).join(", ")}.
        </p>
      ) : null}
    </nav>
  );
}
