"use client";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type EstimateDeleteConfirmDialogProps = {
  message: string;
  isPending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
};

/** Asks before deleting estimate items; it cannot be dismissed while the deletion runs. */
export function EstimateDeleteConfirmDialog({
  message,
  isPending,
  onCancel,
  onConfirm,
}: EstimateDeleteConfirmDialogProps) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !isPending) {
          onCancel();
        }
      }}
    >
      <DialogContent size="sm" showCloseButton={!isPending}>
        <DialogHeader>
          <DialogTitle>Confirmer la suppression</DialogTitle>
          <DialogDescription>{message}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={isPending} onClick={onCancel}>
            Annuler
          </Button>
          <Button type="button" variant="danger-solid" disabled={isPending} onClick={onConfirm}>
            {isPending ? "Suppression..." : "Supprimer"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
