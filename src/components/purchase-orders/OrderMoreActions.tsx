"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ClipboardCopyIcon, TrashIcon } from "lucide-react";

import { PageActionsMenu } from "@/components/data-table/PageActionsMenu";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { useToast } from "@/components/feedback/toast-provider";
import { OnlineBasket } from "@/components/purchase-orders/OnlineBasket";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";

/** The less frequent actions of a draft order: its online basket and its deletion. */
export function OrderMoreActions({ orderId, orderReference, basket }: Readonly<{
  orderId: string;
  orderReference: string;
  /** The order can be passed on the supplier's site. */
  basket: boolean;
}>) {
  const router = useRouter();
  const confirm = useConfirm();
  const toast = useToast();
  const [deleting, setDeleting] = useState(false);

  async function deleteOrder() {
    const confirmed = await confirm({
      title: "Supprimer le bon de commande ?",
      description: `Le bon « ${orderReference} » sera supprimé définitivement.`,
      confirmLabel: "Supprimer",
      tone: "danger",
    });
    if (!confirmed) return;

    setDeleting(true);
    const response = await fetch(`/api/purchase-orders/${orderId}`, { method: "DELETE" }).catch(() => null);
    if (response?.ok) {
      // Replace, without refresh: a refresh right after the push re-rendered the deleted order's page while the list
      // was loading, and the list reads its orders afresh. Back does not lead to a page that no longer exists.
      router.replace("/dashboard/orders");
      return;
    }
    const answer = (await response?.json().catch(() => null)) as { error?: string } | null | undefined;
    toast.error({ title: "Suppression impossible.", description: answer?.error ?? "Erreur lors de la suppression." });
    setDeleting(false);
  }

  const menu = (openBasket?: () => void) => deleting ? (
    <Button variant="outline" type="button" loading>Suppression…</Button>
  ) : (
    <PageActionsMenu label="Autres actions du bon" showText>
      {openBasket ? (
        <>
          <DropdownMenuItem onSelect={openBasket}>
            <ClipboardCopyIcon aria-hidden="true" />
            Panier en ligne
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      ) : null}
      <DropdownMenuItem variant="destructive" onSelect={() => void deleteOrder()}>
        <TrashIcon aria-hidden="true" />
        Supprimer
      </DropdownMenuItem>
    </PageActionsMenu>
  );

  // The basket's dialog stands outside the menu, which unmounts its content when it closes.
  return basket ? <OnlineBasket orderId={orderId}>{menu}</OnlineBasket> : menu();
}
