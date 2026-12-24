"use client";

import type { ReactNode } from "react";

import type { GuardMediumItem } from "@/lib/takeoff/guards";
import { plural } from "@/lib/text/plural";

/** The lines a person should look at before the send, which they do not stop. */
export function RecommendedControl({ items, children }: Readonly<{ items: readonly GuardMediumItem[]; children: ReactNode }>) {
  return (
    <div>
      <p className="m-0 text-xs font-semibold text-foreground">Contrôle recommandé (non bloquant)</p>
      <p className="mt-1 text-xs text-muted-foreground">{plural(items.length, "ligne")} : confiance ou quantité à confirmer.</p>
      {children}
    </div>
  );
}
