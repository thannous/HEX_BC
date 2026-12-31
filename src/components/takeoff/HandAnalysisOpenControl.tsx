"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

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
import { Button } from "@/components/ui/button";
import { userErrorMessage } from "@/lib/http/user-error-message";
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
    readHandAnalysisPlans(projectId, controller.signal).then(next => { if (!controller.signal.aborted) setRead(next); }, () => {
      // A failed read offers nothing: the screens stay as they were without the hand analysis.
      if (!controller.signal.aborted) setRead({ offered: false, plans: [] });
    });
    return () => controller.abort();
  }, [enabled, projectId, refreshKey]);
  return { offered: read?.offered ?? false, plans: read?.offered ? read.plans : [], reading: read === null };
}

export async function openHandAnalysisOnce(projectId: string, plan: HandAnalysisPlan, intentKey: string, revision?: number) {
  try {
    const opened = await openHandAnalysis(projectId, { intent_key: intentKey, plan_file_id: plan.plan_file_id, pages: plan.pages,
      ...(revision !== undefined && { preparation_revision: revision }) });
    return { jobId: opened.job_id, planKey: opened.plan_key, created: !opened.replayed };
  } catch (caught) {
    const jobId = isTakeoffApiError(caught) && caught.code === "TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED"
      && caught.details && typeof caught.details === "object" && "jobId" in caught.details
      && typeof caught.details.jobId === "string" ? caught.details.jobId : null;
    if (jobId) return { jobId, planKey: plan.plan_key, created: false };
    throw caught;
  }
}

/**
 * The command that opens a plan by hand, without any automatic reading (no engine, no cost). Sent again after a lost
 * answer it is the same opening, until `renew`. A plan opened meanwhile is answered as its analysis.
 */
export function useOpenHandAnalysis(projectId: string, onOpened: (opened: HandAnalysisOpened) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const intentKey = useRef<string | null>(null);

  async function open(plan: HandAnalysisPlan) {
    if (busy) return;
    intentKey.current ??= crypto.randomUUID();
    setBusy(true);
    setError(null);
    try {
      const { jobId, planKey } = await openHandAnalysisOnce(projectId, plan, intentKey.current);
      onOpened({ jobId, planKey });
    } catch (caught) {
      setError(userErrorMessage(caught, "Impossible d'ouvrir ce plan à la mesure à la main."));
    } finally {
      setBusy(false);
    }
  }

  const renew = () => { intentKey.current = null; setError(null); };
  return { busy, error, open, renew };
}

/** The confirmation's sentence: the plan, its pages, and what opening it by hand is not. */
export function handAnalysisConfirmation(plan: Pick<HandAnalysisPlan, "name" | "pages" | "page_count">) {
  return `« ${plan.name} » s'ouvre à la mesure à la main sur ${describeHandAnalysisPages(plan.pages, plan.page_count)}, `
    + "pour chaque poste de la liste. "
    + HAND_ANALYSIS_NO_READING;
}

/**
 * The confirmation before « Mesurer ce plan à la main », which names the plan and its pages, for a menu that asks for it
 * from outside. The intention key is kept while the dialog is open, so a retry after a lost answer never opens the plan
 * twice.
 */
export function HandAnalysisDialog({ projectId, plan, open, onOpenChange, onOpened, trigger }: {
  projectId: string;
  plan: HandAnalysisPlan;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpened: (opened: HandAnalysisOpened) => void;
  trigger?: ReactNode;
}) {
  const opening = useOpenHandAnalysis(projectId, (opened) => {
    onOpenChange(false);
    onOpened(opened);
  });

  return (
    <AlertDialog open={open} onOpenChange={(next) => {
      if (opening.busy) return;
      onOpenChange(next);
      opening.renew();
    }}>
      {trigger}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{HAND_ANALYSIS_ACTION} ?</AlertDialogTitle>
          <AlertDialogDescription>{handAnalysisConfirmation(plan)}</AlertDialogDescription>
        </AlertDialogHeader>
        {opening.error ? <p role="alert" className="text-sm text-danger">{opening.error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={opening.busy}>Annuler</AlertDialogCancel>
          <AlertDialogAction loading={opening.busy} onClick={() => void opening.open(plan)}>Ouvrir à la main</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** « Mesurer ce plan à la main » as a button, with its confirmation. */
export function HandAnalysisOpenControl({ variant = "outline", className, ...dialog }: {
  projectId: string;
  plan: HandAnalysisPlan;
  onOpened: (opened: HandAnalysisOpened) => void;
  variant?: "outline" | "primary";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <HandAnalysisDialog {...dialog} open={open} onOpenChange={setOpen} trigger={
      <AlertDialogTrigger render={<Button type="button" variant={variant} size="sm"
        className={cn("self-start", className)} data-testid="mesure-a-la-main-ouvrir" />}>
        {HAND_ANALYSIS_ACTION}
      </AlertDialogTrigger>} />
  );
}
