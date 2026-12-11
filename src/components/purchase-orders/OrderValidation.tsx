"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

export function OrderValidation({ orderId, revision }: { orderId: string; revision: number }) {
  const router = useRouter();
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  function validate() {
    setMessage("");
    startTransition(async () => {
      const { error } = await createSupabaseBrowserClient().rpc("validate_purchase_order_internally", {
        p_order_id: orderId, p_expected_revision: revision,
      });
      if (!error) { router.refresh(); return; }
      setMessage(error.code === "40001" ? "Le bon a changé. Rechargez-le avant de le valider."
        : error.code === "42501" ? "Seuls l’auteur et les administrateurs peuvent valider ce bon."
        : error.message === "PURCHASE_ORDER_SEND_EMPTY" ? "Ajoutez un article au bon avant de le valider."
        : "Validation impossible. Rechargez la page et réessayez.");
    });
  }
  return <div>
    <Button type="button" size="lg" loading={pending} disabled={pending} onClick={validate}>Valider en interne</Button>
    {message && <p role="alert" className="mt-2 text-sm text-danger">{message}</p>}
  </div>;
}
