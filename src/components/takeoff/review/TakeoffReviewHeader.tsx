"use client";

import Link from "next/link";
import type { ReactNode } from "react";

import { JourneyPageHeader } from "@/components/journey/JourneyPage";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { OneLine } from "@/components/ui/one-line";
import { getStatusLabel } from "@/components/takeoff/takeoff-job-list-shared";
import { getBusinessLevelLabel } from "@/lib/takeoff/job-list-labels";

import "./takeoff-review-register.css";

const STATUS_VARIANT: Record<string, NonNullable<BadgeProps["variant"]>> = {
  pending: "warning",
  processing: "warning",
  completed: "success",
  applied: "info",
  failed: "danger",
  canceled: "neutral",
};

export const TAKEOFF_REVIEW_TITLE = "Revue des exceptions & preuves";

/**
 * The review's header in the synthesis register, as the Métrés page has it: the affaire and the plan on the meta
 * line, one title, the job's state and what it read on the context line, and the mode switch with the few ways out
 * as 40 px actions. No ink here: each mode keeps its own apply action as the page's one primary.
 */
export function TakeoffReviewHeader({
  projectId,
  projectName,
  fileName,
  versionNumber,
  status,
  level,
  tableCount,
  itemCount,
  modeSwitch,
  rulesRecovery,
  targetedReview,
}: Readonly<{
  projectId: string;
  projectName: string | null;
  fileName: string | null;
  versionNumber: number | null;
  status: string | null;
  level: string | null;
  tableCount: number;
  itemCount: number;
  modeSwitch: ReactNode;
  rulesRecovery: ReactNode;
  /** Shown only when lines wait there and leaving would drop nothing. */
  targetedReview: { href: string; count: number } | null;
}>) {
  const takeoffHref = `/dashboard/affaires/${projectId}/takeoff`;
  const plan = fileName ?? "Extraction";
  const facts = [
    level ? getBusinessLevelLabel(level) : null,
    `${tableCount} table${tableCount > 1 ? "s" : ""}`,
    `${itemCount} élément${itemCount > 1 ? "s" : ""}`,
    versionNumber !== null ? `V${versionNumber}` : null,
  ].filter(Boolean).join(" · ");

  return (
    <JourneyPageHeader
      breadcrumbs={[
        { label: "Affaires", href: "/dashboard/affaires" },
        ...(projectName ? [{ label: projectName, href: `/dashboard/affaires/${projectId}` }] : []),
        { label: "Métrés", href: takeoffHref },
        { label: versionNumber !== null ? `V${versionNumber} · Revue` : "Revue" },
      ]}
      meta={(
        // Tracks from zero to the names' width: a long plan name never sets the header's minimum width.
        <span className="grid min-w-0 grid-cols-[minmax(0,max-content)_minmax(0,max-content)] gap-1">
          {projectName ? <OneLine>{`${projectName} ·`}</OneLine> : null}
          <OneLine>{plan}</OneLine>
        </span>
      )}
      title={TAKEOFF_REVIEW_TITLE}
      stage="Étude"
      context={(
        <span className="review-header-context">
          {status ? <Badge variant={STATUS_VARIANT[status] ?? "neutral"} size="sm">{getStatusLabel(status)}</Badge> : null}
          <span>{facts}</span>
        </span>
      )}
      actions={(
        <>
          {modeSwitch}
          {rulesRecovery}
          {targetedReview ? (
            <Link href={targetedReview.href} className={buttonVariants({ variant: "outline", size: "lg" })}>
              Revue ciblée · {targetedReview.count} ligne{targetedReview.count > 1 ? "s" : ""}
            </Link>
          ) : null}
          <Link href={takeoffHref} className={buttonVariants({ variant: "ghost", size: "lg" })}>
            Métrés de l’affaire
          </Link>
        </>
      )}
    />
  );
}
