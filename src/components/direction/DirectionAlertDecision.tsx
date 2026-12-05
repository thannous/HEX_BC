"use client";

import { useEffect, useRef, useState, useTransition } from "react";

import { updateDirectionAlertStatusAction } from "@/app/dashboard/_actions/direction";
import { useToast } from "@/components/feedback/toast-provider";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import type { DirectionSyntheticAlert } from "@/lib/direction/alerts";
import type { TakeoffRiskStatus } from "@/lib/takeoff/types";

export type DirectionAlertDecisionStatus = Exclude<TakeoffRiskStatus, "to_process">;

/** An alert is decided on its takeoff job: without a job or alert ids there is nothing to update. */
export function canDecideDirectionAlert(alert: DirectionSyntheticAlert): alert is DirectionSyntheticAlert & { jobId: string } {
  return Boolean(alert.jobId) && alert.alertIds.length > 0;
}

/**
 * Deciding a direction alert, wherever it is shown (the direction dashboard's banner, the affaire's points): a decision
 * opens a note form, the note is required, « À traiter » is set back without one, and when the form closes the focus
 * returns to the control that opened it, or to another decision control of the same alert when that one is gone.
 */
export function useDirectionAlertDecision() {
  const [isPending, startTransition] = useTransition();
  const [editing, setEditing] = useState<{ alertKey: string; status: DirectionAlertDecisionStatus } | null>(null);
  const [note, setNote] = useState("");
  const [focusRequest, setFocusRequest] = useState(0);
  const toast = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const triggers = useRef(new Map<string, HTMLButtonElement>());
  const returnFocusTo = useRef<string | null>(null);

  useEffect(() => {
    if (editing) textareaRef.current?.focus();
  }, [editing]);

  // Runs after the render that follows a close, a confirm or a reset, once the alert's controls are back; the controls
  // stay disabled while the update is pending, so the focus waits for the render that enables them.
  useEffect(() => {
    const key = returnFocusTo.current;
    if (!key || editing || isPending) return;
    const alertKey = key.slice(0, key.lastIndexOf(":"));
    const target = triggers.current.get(key)
      ?? [...triggers.current].find(([triggerKey]) => triggerKey.startsWith(`${alertKey}:`))?.[1];
    if (target) {
      target.focus();
      returnFocusTo.current = null;
    }
  }, [focusRequest, editing, isPending]);

  function triggerRef(triggerKey: string) {
    return (node: HTMLButtonElement | null) => {
      if (node) triggers.current.set(triggerKey, node);
      else triggers.current.delete(triggerKey);
    };
  }

  function open(alert: DirectionSyntheticAlert, status: DirectionAlertDecisionStatus, triggerKey: string) {
    returnFocusTo.current = triggerKey;
    setNote("");
    setEditing({ alertKey: alert.alertKey, status });
  }

  function close() {
    setEditing(null);
    setNote("");
    setFocusRequest((count) => count + 1);
  }

  function confirm(alert: DirectionSyntheticAlert) {
    const reviewNote = note.trim();
    if (!canDecideDirectionAlert(alert) || editing?.alertKey !== alert.alertKey || reviewNote.length === 0) return;
    const status = editing.status;
    startTransition(async () => {
      try {
        await updateDirectionAlertStatusAction({
          projectId: alert.projectId,
          versionId: alert.versionId,
          jobId: alert.jobId,
          alertIds: alert.alertIds,
          status,
          reviewNote,
        });
        toast.success({ title: `Statut mis à jour pour ${alert.projectName}.` });
        close();
      } catch {
        toast.error({ title: "Impossible de mettre à jour cette alerte." });
      }
    });
  }

  function reset(alert: DirectionSyntheticAlert, triggerKey: string) {
    if (!canDecideDirectionAlert(alert)) return;
    returnFocusTo.current = triggerKey;
    startTransition(async () => {
      try {
        await updateDirectionAlertStatusAction({
          projectId: alert.projectId,
          versionId: alert.versionId,
          jobId: alert.jobId,
          alertIds: alert.alertIds,
          status: "to_process",
        });
        toast.success({ title: `Alerte remise « À traiter » pour ${alert.projectName}.` });
      } catch {
        toast.error({ title: "Impossible de mettre à jour cette alerte." });
      }
      setFocusRequest((count) => count + 1);
    });
  }

  return {
    isPending,
    /** The status being decided for this alert, when its note form is open. */
    editingStatus: (alert: DirectionSyntheticAlert) => (editing?.alertKey === alert.alertKey ? editing.status : null),
    note,
    setNote,
    textareaRef,
    triggerRef,
    open,
    close,
    confirm,
    reset,
  };
}

export type DirectionAlertDecision = ReturnType<typeof useDirectionAlertDecision>;

/** The note form of a decision: a required note, then confirm and cancel. */
export function DirectionAlertNoteForm({ alert, decision, confirmLabel, confirmVariant = "primary", className }: Readonly<{
  alert: DirectionSyntheticAlert;
  decision: DirectionAlertDecision;
  confirmLabel: string;
  confirmVariant?: ButtonProps["variant"];
  className?: string;
}>) {
  const noteId = `${alert.alertKey}-note`;
  return (
    <div className={className}>
      <Field className="gap-2">
        <FieldLabel htmlFor={noteId} className="text-xs font-semibold text-foreground-secondary">
          Note de décision
        </FieldLabel>
        <Textarea
          id={noteId}
          ref={decision.textareaRef}
          value={decision.note}
          onChange={(event) => decision.setNote(event.target.value)}
          rows={3}
          className="min-h-20 resize-none text-sm"
          placeholder="Expliquez pourquoi cette alerte est assumée ou fausse."
        />
      </Field>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button
          type="button"
          variant={confirmVariant}
          disabled={decision.note.trim().length === 0}
          loading={decision.isPending}
          onClick={() => decision.confirm(alert)}
        >
          {confirmLabel}
        </Button>
        <Button type="button" variant={confirmVariant === "primary" ? "outline" : "ghost"} onClick={decision.close}>
          Annuler
        </Button>
      </div>
    </div>
  );
}
