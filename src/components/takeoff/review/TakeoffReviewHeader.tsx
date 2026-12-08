"use client";

import { UiText } from "@/components/i18n/ui-copy";
import Link from "next/link";
import type { ReactNode } from "react";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { Badge, type BadgeProps } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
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
    <AffairePageHead projectId={projectId} projectName={projectName} parents={[{ label: <UiText value="Métrés" />, href: takeoffHref }]}
      title={TAKEOFF_REVIEW_TITLE}
      stage="Étude"
      tag={status ? <Badge variant={STATUS_VARIANT[status] ?? "neutral"} size="sm">{getStatusLabel(status)}</Badge> : undefined}
      context={`${plan} · ${facts}`}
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
