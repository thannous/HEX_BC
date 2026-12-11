"use client";

import { useEffect, useState } from "react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { errorMessageOr } from "@/components/takeoff/error-message";
import { Button } from "@/components/ui/button";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { openHandAnalysis, readHandAnalysisPlans } from "@/lib/takeoff/hand-analysis-client";
import {
  describeHandAnalysisPages,
  HAND_ANALYSIS_ACTION,
  HAND_ANALYSIS_NO_READING,
  type HandAnalysisPlan,
  type HandAnalysisPlans,
} from "@/lib/takeoff/hand-analysis-contracts";
import { cn } from "@/lib/utils";

/** Where a plan opened by hand (or the analysis it already had) is measured: its analysis and the plan's identity. */
export type HandAnalysisOpened = { jobId: string; planKey: string | null };

/**
 * The affaire's plans for « Mesurer ce plan à la main », read for the member of the session (nothing when the
 * company's flag is off or the member is not the affaire's operator). Not read while `enabled`
 * is false: a screen that would show none of it asks nothing. Read again when `refreshKey` changes (a preparation
 * saved or confirmed again changes which plans may be opened); the previous answer stays shown until the new one.
 */
export function useHandAnalysisPlans(projectId: string, enabled = true, refreshKey: string | number | null = null) {
  const [read, setRead] = useState<HandAnalysisPlans | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    readHandAnalysisPlans(projectId, controller.signal).then(setRead, () => {
      // A failed read offers nothing: the screens stay as they were without the hand analysis.
      if (!controller.signal.aborted) setRead({ offered: false, plans: [] });
    });
    return () => controller.abort();
  }, [enabled, projectId, refreshKey]);
  return { offered: read?.offered ?? false, plans: read?.offered ? read.plans : [] };
}

/** The confirmation's sentence: the plan, its pages, and what opening it by hand is not. */
export function handAnalysisConfirmation(plan: Pick<HandAnalysisPlan, "name" | "pages" | "page_count">) {
  return `« ${plan.name} » s’ouvre à la mesure à la main sur ${describeHandAnalysisPages(plan.pages, plan.page_count)}, `
    + "pour chaque poste de la liste : vous y posez repères et tracés, les retenez, les revoyez et les envoyez au devis. "
    + HAND_ANALYSIS_NO_READING;
}

/**
 * « Mesurer ce plan à la main », after one confirmation that names the plan and its pages: the plan the affaire's
 * confirmed preparation names is opened without any automatic reading (no engine, no cost). The intention key is kept
 * while the dialog is open, so a retry after a lost answer never opens the plan twice. A plan opened meanwhile is
 * answered as its analysis.
 */
export function HandAnalysisOpenControl({ projectId, plan, onOpened, variant = "outline", className }: {
  projectId: string;
  plan: HandAnalysisPlan;
  onOpened: (opened: HandAnalysisOpened) => void;
  variant?: "outline" | "primary";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [intentKey, setIntentKey] = useState<string | null>(null);

  async function confirm() {
    if (busy || !intentKey) return;
    setBusy(true);
    setError(null);
    try {
      const opened = await openHandAnalysis(projectId, { intent_key: intentKey, plan_file_id: plan.plan_file_id, pages: plan.pages });
      setOpen(false);
      onOpened({ jobId: opened.job_id, planKey: opened.plan_key });
    } catch (caught) {
      const jobId = isTakeoffApiError(caught) && caught.code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED"
        && caught.details && typeof caught.details === "object" && "jobId" in caught.details
        && typeof caught.details.jobId === "string" ? caught.details.jobId : null;
      if (jobId) {
        setOpen(false);
        onOpened({ jobId, planKey: plan.plan_key });
        return;
      }
      setError(errorMessageOr(caught, "Impossible d’ouvrir ce plan à la mesure à la main."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => {
      if (busy) return;
      setOpen(next);
      if (next) setIntentKey(crypto.randomUUID());
      else setError(null);
    }}>
      <AlertDialogTrigger render={<Button type="button" variant={variant} size="sm"
        className={cn("self-start pointer-coarse:min-h-11", className)} data-testid="mesure-a-la-main-ouvrir" />}>
        {HAND_ANALYSIS_ACTION}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{HAND_ANALYSIS_ACTION} ?</AlertDialogTitle>
          <AlertDialogDescription>{handAnalysisConfirmation(plan)}</AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Annuler</AlertDialogCancel>
          <AlertDialogAction loading={busy} onClick={() => void confirm()}>Ouvrir à la main</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
