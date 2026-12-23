"use client";

import Link from "next/link";

import { errorMessageOr } from "@/components/takeoff/error-message";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { wayOut, type WayOut } from "@/lib/takeoff/object-reading/screen";

const TOUCH = "mt-2 pointer-coarse:min-h-11";
const LABELS: Record<Exclude<WayOut, "key">, string> = {
  scale: "Indiquer l’échelle", mask: "Masquer une zone", book: "Voir le carnet", reload_book: "Recharger le carnet", price: "Voir le nouveau prix", anew: "Voir le prix",
  follow: "Voir la lecture", retry: "Réessayer", reopen: "Recharger la page",
};

export const KEY_HREF = "/dashboard/profile#section-cle-api";

/** A refusal in its own sentence, and the one gesture that gets the person past it. */
export function ObjectRefusal({ error, onWay }: { error: unknown; onWay: (way: Exclude<WayOut, "key" | "reopen">) => void }) {
  const way = wayOut(isTakeoffApiError(error) ? error.code : null);
  return (
    <Alert variant="warning" role="alert" hideIcon>
      <p>{errorMessageOr(error, "La réponse n’est pas arrivée : réessayez.")}</p>
      {way === null ? null : way === "key" ? <Link className={buttonVariants({ size: "sm", className: TOUCH })} href={KEY_HREF}>Ajouter ma clé</Link>
        : <Button size="sm" className={TOUCH} onClick={() => (way === "reopen" ? window.location.reload() : onWay(way))}>{LABELS[way]}</Button>}
    </Alert>
  );
}
