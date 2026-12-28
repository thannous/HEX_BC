"use client";

import { useState } from "react";

import { stopTakeoffLaunchRequestAction } from "@/app/dashboard/affaires/_actions/takeoff";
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
import { wakeAnalysisProgress } from "@/lib/affaires/analysis-progress-wake";
import { cn } from "@/lib/utils";

/**
 * « Arrêter le reste du métré »: the plans of a running launch not read yet are stopped after one confirmation; the plans
 * read stay. The server checks again who may stop it and that it still runs.
 */
export function TakeoffLaunchStopControl({ projectId, requestId, disabled = false, className, onStopped }: {
  projectId: string;
  requestId: string;
  disabled?: boolean;
  className?: string;
  /** After the stop: the screen reads the takeoff's state again. */
  onStopped: (outcome: "stopped" | "not_running") => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function stop() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await stopTakeoffLaunchRequestAction({ projectId, requestId });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setOpen(false);
      wakeAnalysisProgress();
      onStopped(result.data.outcome);
    } catch {
      setError("Impossible d'arrêter le métré. Réessayez.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(next) => {
      if (busy) return;
      setOpen(next);
      if (!next) setError(null);
    }}>
      <AlertDialogTrigger render={<Button type="button" variant="danger" size="sm"
        className={cn("pointer-coarse:min-h-11", className)} disabled={disabled} />}>
        Arrêter le reste du métré
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Arrêter le reste du métré ?</AlertDialogTitle>
          <AlertDialogDescription>
            Les plans déjà lus restent dans l&apos;analyse. Les plans qui n&apos;ont pas encore été lus ne le seront pas : vous pourrez
            relancer le métré ensuite.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Laisser tourner</AlertDialogCancel>
          <AlertDialogAction variant="danger" loading={busy} onClick={() => void stop()}>Arrêter le reste du métré</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
