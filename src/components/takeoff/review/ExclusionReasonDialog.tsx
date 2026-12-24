"use client";

import { useCallback, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { plural } from "@/lib/text/plural";

type ExclusionReasonDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  count: number;
  onConfirm: (reason: string) => void;
  /** A reason proposed when the dialog mounts (the targeted review's « Retirer la ligne »); the user may edit it. */
  defaultReason?: string;
};

/** Asks for the mandatory exclusion reason before excluding takeoff items. */
export function ExclusionReasonDialog({
  open,
  onOpenChange,
  count,
  onConfirm,
  defaultReason = "",
}: ExclusionReasonDialogProps) {
  const reasonId = useId();
  const [reason, setReason] = useState(defaultReason);
  const canConfirm = reason.trim().length > 0;
  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        setReason("");
      }
      onOpenChange(nextOpen);
    },
    [onOpenChange]
  );

  return (
    <Dialog closeOnOutsidePress={false} open={open} onOpenChange={handleOpenChange}>
      <DialogContent size="sm">
        <DialogHeader>
          <DialogTitle>
            Exclure {plural(count, "ligne")}
          </DialogTitle>
          <DialogDescription>
            Le motif reste visible et la ligne peut être réintégrée.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor={reasonId}>Motif d&apos;exclusion (obligatoire)</FieldLabel>
          <Textarea
            id={reasonId}
            rows={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Indiquer le motif d'exclusion…"
            maxLength={500}
            required
          />
        </Field>
        <DialogFooter>
          <DialogClose render={<Button variant="outline" />}>Annuler</DialogClose>
          <Button
            variant="danger"
            disabled={!canConfirm}
            onClick={() => {
              onConfirm(reason.trim());
              handleOpenChange(false);
            }}
          >
            Exclure
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
