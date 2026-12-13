"use client";

import { useId } from "react";
import { ArrowUpRight } from "lucide-react";

import { Disclosure } from "@/components/ui/disclosure";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { canAddToCatalogue } from "@/lib/catalogue/access";

/** The catalogue's supplier workbook preview opens separately so the dossier stays in place. */
export function SupplierTariffImportLink() {
  const actionId = useId();
  const scopeId = useId();
  const tabId = useId();
  return (
    <a href="/dashboard/products/import-workbook" target="_blank" rel="noopener noreferrer"
      aria-labelledby={actionId} aria-describedby={`${scopeId} ${tabId}`}
      className="inline-flex min-h-11 min-w-0 flex-col justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
      <span id={actionId} className="inline-flex items-center gap-1 text-sm font-medium text-primary underline underline-offset-2">
        Importer un tarif fournisseur
        <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
      </span>
      <span id={scopeId} className="text-xs text-muted-foreground">Excel · catalogue de l’entreprise</span>
      <span id={tabId} className="sr-only">Ouvre un nouvel onglet.</span>
    </a>
  );
}

/**
 * Where a supplier's documents go (TI-691): the owner dropped two quotes and an order proof among the pieces of the
 * tender, where they were classified as annexes. A quote is attached to its card in the material request, the
 * supplier's confirmation to the purchase order; the dossier keeps the pieces of the market. The affaire's
 * navigation already leads to « Achats »: the hint names the tab, it does not repeat its link.
 */
export function SupplierDocumentsHint({ className }: Readonly<{ className?: string }>) {
  const role = useOptionalUserContext()?.profile?.tenant_role;
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
      <Disclosure label="Devis et confirmations" className={className ?? "min-w-0 flex-1 basis-48 text-sm text-muted-foreground"}>
        <p>Dans Achats, joignez le devis à la demande de matériel et la confirmation au bon de commande.</p>
      </Disclosure>
      {role && canAddToCatalogue(role) ? <SupplierTariffImportLink /> : null}
    </div>
  );
}
