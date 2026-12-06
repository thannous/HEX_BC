"use client";

import Link from "next/link";

import { JourneyPageHeader } from "@/components/journey/JourneyPage";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StateSign } from "@/components/ui/state-sign";
import type { TakeoffApplyReadiness } from "@/lib/takeoff/apply-readiness";

import { TAKEOFF_REVIEW_TITLE } from "./TakeoffReviewHeader";
import "./takeoff-review-register.css";

function trail(projectId: string, projectName: string | null) {
  return [
    { label: "Affaires", href: "/dashboard/affaires" },
    ...(projectName ? [{ label: projectName, href: `/dashboard/affaires/${projectId}` }] : []),
    { label: "Métrés", href: `/dashboard/affaires/${projectId}/takeoff` },
    { label: "Revue" },
  ];
}

/**
 * The page's header while the job is read. The page renders it in the place of the loaded header, so what follows the
 * header (the request's plans) stays mounted from the first paint whatever the state.
 */
export function TakeoffReviewLoadingHeader({ projectId, projectName }: { projectId: string; projectName: string | null }) {
  return (
    <JourneyPageHeader breadcrumbs={trail(projectId, projectName)} meta={projectName ?? undefined}
      title={TAKEOFF_REVIEW_TITLE} stage="Étude" context="Chargement de l’extraction…" />
  );
}

/** The review's place while the job is read. */
export function TakeoffReviewLoadingBody() {
  return (
    <div className="review-card" role="status" aria-label="Chargement de la revue">
      {Array.from({ length: 6 }).map((_, i) => (
        <Skeleton key={i} className="h-4" style={{ width: `${60 + (i % 3) * 15}%` }} />
      ))}
    </div>
  );
}

/** The page's header when the job could not be read: why, and the way back to the affaire's métrés. */
export function TakeoffReviewErrorHeader({ projectId, projectName, message }: {
  projectId: string;
  projectName: string | null;
  message: string;
}) {
  return (
    <JourneyPageHeader
      breadcrumbs={trail(projectId, projectName)}
      meta={projectName ?? undefined}
      title={TAKEOFF_REVIEW_TITLE}
      stage="Étude"
      context={<span role="alert">{message}</span>}
      actions={(
        <Link href={`/dashboard/affaires/${projectId}/takeoff`} className={buttonVariants({ variant: "outline", size: "lg" })}>
          Métrés de l’affaire
        </Link>
      )}
    />
  );
}

/** Production mode's apply action: its readiness as a sign and a sentence, and the mode's one ink button. */
export function TakeoffApplyReadinessBar({
  readiness,
  includedCount,
  onOpenApplyWizard,
}: {
  readiness: TakeoffApplyReadiness;
  includedCount: number;
  onOpenApplyWizard: () => void;
}) {
  return (
    <div className="review-card review-apply">
      <p id="takeoff-apply-readiness" className="text-sm" role="status">
        {readiness.state === "ready" ? (
          <span className="review-state">
            <StateSign kind="validated" />
            Prêt à envoyer ({includedCount} ligne{includedCount > 1 ? "s" : ""})
          </span>
        ) : (
          <span className="review-state text-muted-foreground">
            <StateSign kind="proposed" />
            {readiness.message}
          </span>
        )}
      </p>
      <Button
        variant="primary"
        size="lg"
        className="w-full sm:w-auto"
        disabled={!readiness.canOpen}
        aria-describedby="takeoff-apply-readiness"
        onClick={onOpenApplyWizard}
      >
        Envoyer au tableau de chiffrage
      </Button>
    </div>
  );
}
