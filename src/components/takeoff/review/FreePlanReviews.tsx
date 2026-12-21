"use client";

import Link from "next/link";
import useSWR from "swr";
import { freePlanReviewsAction } from "@/app/dashboard/affaires/_actions/free-plan-reviews";
import { takeoffReviewHref } from "@/lib/takeoff/review-href";

export function FreePlanReviews({ projectId, versionId, viewer, plansOnly }: {
  projectId: string; versionId?: string; viewer: string; plansOnly?: boolean;
}) {
  const { data, error } = useSWR(["free-plan-reviews", projectId, versionId, viewer], async () => {
    const result = await freePlanReviewsAction(projectId, versionId);
    if (!result.ok) throw new Error(result.error.message);
    return result.data;
  });
  if (error) return <p role="status" className="text-sm">Revue des métrés indisponible.</p>;
  if (!data?.length) return plansOnly ? <p role="status" className="text-sm text-muted-foreground">
    {data ? "Aucun ouvrage à revoir pour cette affaire." : "Chargement des ouvrages…"}
  </p> : null;
  const pending = data.reduce((n, plan) => n + plan.pending, 0);
  return <section className="space-y-2 rounded-card border border-border bg-surface p-4 text-sm">
    <h3 className="font-semibold">{versionId ? `Métré · ${pending} à vérifier` : "Ouvrages relevés sur les plans"}</h3>
    {data.map(plan => <Link key={plan.id} className="flex flex-wrap justify-between gap-2 border-t border-border-subtle pt-2 hover:underline"
      href={takeoffReviewHref({ projectId, jobId: plan.id, versionId: plan.version })}>
      <span className="min-w-0 break-words font-medium text-primary">{plan.name}</span>
      <span>{!versionId && `${plan.total} ouvrage${plan.total !== 1 ? "s" : ""} · `}{plan.pending ? plan.pending + " à vérifier" : "Revu"}</span>
    </Link>)}
  </section>;
}
