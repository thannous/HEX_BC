"use client";

import { useId, useState, type FormEvent, type ReactNode } from "react";

import { useConfirm } from "@/components/feedback/confirm-provider";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TaskDialogContent } from "@/components/ui/task-dialog";

type FormDialogProps = Readonly<{
  open: boolean;
  title: string;
  submitLabel: string;
  /** The write is on its way: nothing closes the dialog, and it is sent once. */
  pending: boolean;
  /** Why the last attempt was refused, said beside its button; the typed values stay. */
  error?: string | null;
  submitDisabled?: boolean;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  /** Saved or given up: the owner closes the dialog and forgets what was typed. */
  onClose: () => void;
  /** Lays out the fields. */
  className?: string;
  children: ReactNode;
}>;

/**
 * A short form of the administration in a dialog: a list is read first, its form opens from a button of the header or of
 * a row. Once something was typed, leaving asks before throwing it away.
 */
export function FormDialog({ open, onClose, ...form }: FormDialogProps) {
  // Mounted with each opening: what was touched belongs to one opening.
  return open ? <OpenFormDialog onClose={onClose} {...form} /> : null;
}

function OpenFormDialog({ title, submitLabel, pending, error, submitDisabled, onSubmit, onClose, className, children }: Omit<FormDialogProps, "open">) {
  const formId = useId();
  const confirm = useConfirm();
  const [touched, setTouched] = useState(false);

  async function leave() {
    if (pending) return;
    if (touched && !await confirm({
      title: "Abandonner la saisie ?",
      confirmLabel: "Abandonner",
      cancelLabel: "Continuer la saisie",
      tone: "danger",
    })) return;
    onClose();
  }

  return (
    <Dialog open onOpenChange={(next) => { if (!next) void leave(); }}
      dismissible={!touched && !pending} onDismissAttempt={() => void leave()}>
      <TaskDialogContent
        title={title}
        bodyLabel={`Formulaire : ${title}`}
        opensInField
        footerAlert={error ? <Alert variant="danger">{error}</Alert> : null}
        actions={<>
          <Button variant="outline" disabled={pending} onClick={() => void leave()}>Annuler</Button>
          <Button type="submit" form={formId} loading={pending} disabled={submitDisabled}>{submitLabel}</Button>
        </>}
      >
        <form id={formId} onChange={() => setTouched(true)} onSubmit={onSubmit} className={className}>
          {children}
        </form>
      </TaskDialogContent>
    </Dialog>
  );
}
