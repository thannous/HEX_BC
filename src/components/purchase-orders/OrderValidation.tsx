"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { useUserContext } from "@/lib/auth/user-context";
import { loadActionClient, SESSION_CHANGED } from "@/lib/supabase/action-client";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export function OrderValidation({ orderId, revision }: { orderId: string; revision: number }) {
  const router = useRouter();
  const { profile } = useUserContext();
  const [message, setMessage] = useState("");
  const [pending, startTransition] = useTransition();
  function validate() {
    setMessage("");
    startTransition(async () => {
      try {
        const supabase = await loadActionClient(profile?.id);
        if (!supabase) {
          setMessage(SESSION_CHANGED);
          return;
        }
        const { error } = await supabase.rpc("validate_purchase_order_internally", {
          p_order_id: orderId, p_expected_revision: revision,
        });
        if (!error) { router.refresh(); return; }
        setMessage(error.code === "40001" ? "Le bon a changé. Rechargez-le avant de le valider."
          : error.code === "42501" ? "Seuls l’auteur et les administrateurs peuvent valider ce bon."
          : error.message === "PURCHASE_ORDER_SEND_EMPTY" ? "Ajoutez un article au bon avant de le valider."
          : "Validation impossible. Rechargez la page et réessayez.");
      } catch {
        setMessage("Impossible de confirmer la validation. Rechargez la page pour vérifier le bon.");
      }
    });
  }
  return <div>
    <Button type="button" loading={pending} disabled={pending} onClick={validate}>Valider en interne</Button>
    {message && <Alert variant="danger" className="mt-2">{message}</Alert>}
  </div>;
}
