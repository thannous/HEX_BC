"use client";
import type { ReactNode } from "react";
import { TakeoffReasonText } from "./TakeoffReasonText";
import type { HeldReading } from "@/lib/takeoff/plan-sheet";
import { TakeoffAssumeControls } from "./TakeoffAssumeControls";

/**
 * A reading that has not started: why it waits and, where the page shows the request through this card alone, the gesture
 * that starts it (« Reprendre », « Prendre en charge »), so that the member does not have to look for it in the estimate.
 * Beside a gesture that reads « avec ma clé API », the reason names no plan to resume with.
 */
export function WaitingReading({ projectId, requestId, held, waiting, onRequestChanged, cancel }: {
  projectId: string; requestId: string; held?: HeldReading; waiting: string | null; onRequestChanged?: () => void;
  /** « Annuler ce lancement », for a member who may cancel it. */
  cancel?: ReactNode;
}) {
  const action = onRequestChanged ? held?.action : undefined;
  const assumes = action && (action.kind === "take_on" || action.kind === "resume") && action.label ? { kind: action.kind, label: action.label } : null;
  // The request's own reason first, read with its gesture: the settings' sentence may still be the one of before a gesture.
  const reason = held?.reason?.message ?? waiting ?? "La lecture n’a pas encore démarré.";
  return (
    <div className="grid min-w-0 gap-2 text-sm text-foreground-secondary">
      {action && assumes && onRequestChanged ? (
        <TakeoffAssumeControls key={requestId + ":" + action.mandateRevision} projectId={projectId} requestId={requestId}
          revision={action.mandateRevision} action={assumes.kind} label={assumes.label} busyLabel="Enregistrement…"
          className="pointer-coarse:min-h-11" onChanged={onRequestChanged}
          waitingReason={{ code: held?.reason?.code, message: reason }} />
      ) : <>
        <p role="status"><TakeoffReasonText message={reason} /></p>
        {action?.kind === "open_mac" && (
          <p>Ouvrez MergeOne sur le Mac connecté pour reprendre ce métré avec votre forfait.</p>
        )}
      </>}
      {cancel}
    </div>
  );
}
