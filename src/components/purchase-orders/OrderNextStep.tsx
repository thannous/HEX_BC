"use client";

import { useId, useState, type ReactNode } from "react";

import { usePurchaseOrderStatusUpdate } from "@/components/PurchaseOrderStatusUpdater";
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
import type { OrderStatus } from "@/lib/purchase-orders/lifecycle";

/** Keep the action group named for screen readers without repeating the status above the document. */
export function OrderNextStep({
  title,
  actions,
  children,
}: Readonly<{ title: string; actions: ReactNode; children?: ReactNode }>) {
  const headingId = useId();
  return (
    <section data-order-actions="" aria-labelledby={headingId} className="mt-4 min-w-0">
      <h2 id={headingId} className="sr-only">{title}</h2>
      <div className="flex flex-wrap items-center gap-2 empty:hidden">{actions}</div>
      <div className="mt-2 space-y-2 empty:hidden">{children}</div>
    </section>
  );
}

/**
 * The status changes an order of an affaire may take without proof — canceled, back to draft, reopened — as named
 * actions apart from the step's own action (TI-691: a status selector beside « Confirmer la commande… » read as a way to
 * order without proof). The same direct write as before; the database still refuses anything else.
 */
export function OrderStatusShortcuts({ orderId, reference, status }: Readonly<{ orderId: string; reference: string; status: OrderStatus }>) {
  const { update, saving, error } = usePurchaseOrderStatusUpdate(orderId);
  const [canceling, setCanceling] = useState(false);
  // A refusal shown in the cancel dialog is not shown again under the buttons once the dialog is closed.
  const [cancelTried, setCancelTried] = useState(false);
  const canCancel = status === "draft" || status === "sent";
  const toDraft = status === "sent" ? "Remettre en brouillon" : status === "canceled" ? "Rouvrir en brouillon" : null;
  if (!canCancel && !toDraft) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      {toDraft ? (
        <Button variant="outline" size="sm" type="button" loading={saving && !canceling}
          onClick={() => { setCancelTried(false); void update("draft"); }}>
          {toDraft}
        </Button>
      ) : null}
      {canCancel ? (
        <Button variant="ghost" size="sm" type="button" className="text-danger hover:text-danger" disabled={saving}
          onClick={() => setCanceling(true)}>
          Annuler le bon…
        </Button>
      ) : null}
      {error && !canceling && !cancelTried ? <p role="alert" className="w-full text-sm text-danger">{error}</p> : null}
      {canceling ? (
        <Dialog open onOpenChange={(open) => { if (!open) setCanceling(false); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{`Annuler le bon ${reference}`}</DialogTitle>
              <DialogDescription>
                Le bon reste lisible, annulé : il n’est plus à envoyer ni à confirmer. Vous pourrez le rouvrir en brouillon.
              </DialogDescription>
            </DialogHeader>
            {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
            <DialogFooter>
              <DialogClose render={<Button variant="outline" size="lg" type="button" />}>Garder le bon</DialogClose>
              <Button
                variant="danger-solid"
                size="lg"
                type="button"
                loading={saving}
                onClick={() => {
                  setCancelTried(true);
                  void update("canceled").then((saved) => { if (saved) setCanceling(false); });
                }}
              >
                Annuler le bon
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
