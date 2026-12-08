"use client";

import { useState } from "react";

import { cancelTakeoffLaunchRequestAction } from "@/app/dashboard/affaires/_actions/takeoff";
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
 * « Annuler ce lancement »: a launch that has not started is canceled after one confirmation; the takeoff's options then
 * launch again with the current preparation. The server checks again who may cancel and that it has not started.
 */
export function TakeoffLaunchCancelControl({ projectId, requestId, disabled = false, className, onCanceled }: {
  projectId: string;
  requestId: string;
  disabled?: boolean;
  className?: string;
  /** After the cancel: the screen reads the takeoff's state again. */
  onCanceled: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function cancel() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await cancelTakeoffLaunchRequestAction({ projectId, requestId });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      setOpen(false);
      wakeAnalysisProgress();
      onCanceled();
    } catch {
      setError("Impossible d’annuler le lancement. Réessayez.");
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
      <AlertDialogTrigger render={<Button type="button" variant="outline" size="sm"
        className={cn("pointer-coarse:min-h-11", className)} disabled={disabled} />}>
        Annuler ce lancement
      </AlertDialogTrigger>
      <AlertDialogContent size="sm">
        <AlertDialogHeader>
          <AlertDialogTitle>Annuler ce lancement ?</AlertDialogTitle>
          <AlertDialogDescription>
            Le métré ne démarrera pas. Vos options restent enregistrées : vous pourrez relancer.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Garder ce lancement</AlertDialogCancel>
          <AlertDialogAction variant="danger" loading={busy} onClick={() => void cancel()}>Annuler ce lancement</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
