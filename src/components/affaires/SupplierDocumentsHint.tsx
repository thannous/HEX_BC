import { Disclosure } from "@/components/ui/disclosure";

/**
 * Where a supplier's documents go (TI-691): the owner dropped two quotes and an order proof among the pieces of the
 * tender, where they were classified as annexes. A quote is attached to its card in the material request, the
 * supplier's confirmation to the purchase order; the dossier keeps the pieces of the market. The affaire's
 * navigation already leads to « Achats »: the hint names the tab, it does not repeat its link.
 */
export function SupplierDocumentsHint({ className }: Readonly<{ className?: string }>) {
  return (
    <Disclosure label="Pièces des fournisseurs" className={className ?? "text-sm text-muted-foreground"}>
      <p>Dans Achats, joignez le devis à la demande de matériel et la confirmation au bon de commande.</p>
    </Disclosure>
  );
}
