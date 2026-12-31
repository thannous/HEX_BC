"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { z } from "zod";

import { Alert } from "@/components/ui/alert";
import { useSingleSubmission } from "@/hooks/useSingleSubmission";
import { isUncertainWriteStatus, OUTCOME_UNKNOWN_MESSAGE } from "@/lib/http/user-error-message";
import type { createPurchaseOrderSchema, updatePurchaseOrderSchema } from "@/lib/purchase-orders/schemas";
import { asRecord, toNonEmptyString, UUID_PATTERN } from "@/lib/value-guards";

type OrderWrite =
  | { method: "POST"; body: z.input<typeof createPurchaseOrderSchema> }
  | { method: "PUT"; id: string; body: z.input<typeof updatePurchaseOrderSchema>; onConflict: () => void };

export function useOrderSubmission() {
  const router = useRouter();
  const { pending, completedId, submit } = useSingleSubmission();
  const [formError, setFormError] = useState<string | null>(null);

  function submitOrder(write: OrderWrite) {
    return submit(async () => {
      const path = write.method === "POST" ? "/api/purchase-orders" : `/api/purchase-orders/${write.id}`;
      try {
        const response = await fetch(path, {
          method: write.method,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(write.body),
        });
        if (write.method === "PUT" && response.status === 409) {
          write.onConflict();
          return null;
        }
        if (isUncertainWriteStatus(response.status)) {
          setFormError(OUTCOME_UNKNOWN_MESSAGE);
          return null;
        }

        const result = asRecord(await response.json());
        if (!response.ok) {
          setFormError(toNonEmptyString(result?.error) ?? OUTCOME_UNKNOWN_MESSAGE);
          return null;
        }
        if (write.method === "PUT" && result?.success === true) return write.id;
        if (write.method === "POST" && typeof result?.id === "string" && UUID_PATTERN.test(result.id)) return result.id;
      } catch {
        // A dropped request and a truncated receipt are both ambiguous. Never retry a creation automatically.
      }
      setFormError(OUTCOME_UNKNOWN_MESSAGE);
      return null;
    }, (id) => {
      router.push(`/dashboard/orders/${id}`);
      router.refresh();
    });
  }

  const receipt = completedId && (
    <Alert variant="success" action={
      <Link href={`/dashboard/orders/${completedId}`} className="font-medium underline">Ouvrir le bon de commande</Link>
    }>
      Bon de commande enregistré.
    </Alert>
  );
  return { pending, receipt, submitOrder, formError, setFormError };
}
