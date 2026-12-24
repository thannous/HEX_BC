"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { useUserContext } from "@/lib/auth/user-context";
import { loadActionClient, SESSION_CHANGED } from "@/lib/supabase/action-client";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import {
  PURCHASE_ORDER_STATUS_LABELS,
  PURCHASE_ORDER_STATUSES,
  type OrderStatus,
} from "@/lib/purchase-orders/lifecycle";
import { purchaseOrderStatusErrorMessage } from "@/lib/purchase-orders/status-errors";
import { cn } from "@/lib/utils";

type StatusOption = { value: OrderStatus; label: string };

const STATUS_OPTIONS: StatusOption[] = PURCHASE_ORDER_STATUSES.map((value) => ({
  value,
  label: PURCHASE_ORDER_STATUS_LABELS[value],
}));

type PurchaseOrderStatusUpdaterProps = {
  orderId: string;
  status: OrderStatus;
  onSaved?: () => void;
  /** Lets a visible label (e.g. a dialog field) name the select instead of the default aria-label. */
  selectId?: string;
  className?: string;
  /** TI-691: the statuses offered, in this order (an order of an affaire is only canceled or reopened here). */
  statuses?: readonly OrderStatus[];
};

/**
 * Writes an order's status as the order pages always have: a direct update the database guards (RLS, the lifecycle of
 * an affaire's order), its refusal named. Shared by the status selector and the explicit actions of an affaire's order.
 */
export function usePurchaseOrderStatusUpdate(orderId: string, onSaved?: () => void) {
  const router = useRouter();
  const { profile } = useUserContext();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function update(next: OrderStatus): Promise<boolean> {
    setError(null);
    setSaving(true);
    try {
      const supabase = await loadActionClient(profile?.id);
      if (!supabase) {
        setError(SESSION_CHANGED);
        return false;
      }
      const { data, error: updateError } = await supabase
        .from("purchase_orders")
        .update({ status: next })
        .eq("id", orderId)
        .select("id")
        .maybeSingle();
      if (updateError) {
        setError(purchaseOrderStatusErrorMessage(updateError.message));
        return false;
      }
      if (data?.id !== orderId) {
        setError("Le bon n’a pas été modifié. Rechargez la page avant de réessayer.");
        return false;
      }
    } catch {
      setError("Impossible de confirmer le statut. Rechargez la page pour le vérifier.");
      return false;
    } finally {
      setSaving(false);
    }
    router.refresh();
    onSaved?.();
    return true;
  }

  return { update, saving, error };
}

export function PurchaseOrderStatusUpdater({
  orderId,
  status,
  onSaved,
  selectId,
  className,
  statuses,
}: PurchaseOrderStatusUpdaterProps) {
  const [value, setValue] = useState<OrderStatus>(status);
  const { update, saving, error } = usePurchaseOrderStatusUpdate(orderId, onSaved);

  async function onSave() {
    await update(value);
  }

  const hasChanged = value !== status;

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <NativeSelect
        id={selectId}
        size="sm"
        name="order-status"
        aria-label={selectId ? undefined : "Statut de la commande"}
        wrapperClassName="w-auto min-w-40"
        value={value}
        onChange={(event) => setValue(event.target.value as OrderStatus)}
      >
        {(statuses ? STATUS_OPTIONS.filter((option) => statuses.includes(option.value)) : STATUS_OPTIONS).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </NativeSelect>
      {hasChanged ? (
        // Beside the page's own actions it stays an outline: the ink is the order's next step.
        <Button variant={selectId ? "primary" : "outline"} loading={saving} onClick={onSave} type="button">
          Mettre à jour
        </Button>
      ) : null}
      {error ? (
        <Alert variant="danger" className="w-full">{error}</Alert>
      ) : null}
    </div>
  );
}
