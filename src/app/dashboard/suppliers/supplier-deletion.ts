import { plural } from "@/lib/text/plural";

/** What the server did with a supplier asked for deletion (deleteSupplier in src/lib/catalogue/suppliers.ts). */
export type SupplierDeletionMode = "deleted" | "archived";

/**
 * The question asked before the request. The usage count is the orders the member can read (row policies show an
 * engineer only their own), so the question speaks of those; the server also archives instead of deleting when the
 * supplier is still referenced elsewhere (another order, a price, an article's reference). The question promises
 * only what the server may do (#620).
 */
export function supplierDeletionPrompt(name: string, linkedOrdersCount: number) {
  if (linkedOrdersCount > 0) {
    return {
      title: `Archiver « ${name} » ?`,
      description: `Cité dans ${plural(linkedOrdersCount, "bon")} de commande que vous pouvez consulter ; ${linkedOrdersCount > 1 ? "ils sont conservés" : "il est conservé"}. Le fournisseur sera archivé et quittera la liste active.`,
      confirmLabel: "Archiver",
      tone: "danger" as const,
    };
  }
  return {
    title: `Supprimer « ${name} » ?`,
    description:
      "Suppression définitive, sauf s’il est encore cité ailleurs (tarifs, articles, autres bons) : il sera alors archivé.",
    confirmLabel: "Supprimer",
    tone: "danger" as const,
  };
}

/**
 * What the page says once the server answered: what it did. An archive the member asked for is said plainly; an
 * archive instead of the deletion asked says why nothing was deleted.
 */
export function supplierDeletionOutcome(name: string, mode: SupplierDeletionMode, asked: "delete" | "archive") {
  if (mode === "deleted") return `« ${name} » a été supprimé du référentiel.`;
  return asked === "archive"
    ? `« ${name} » a été archivé et retiré de la liste active.`
    : `« ${name} » a été archivé et retiré de la liste active : il est encore référencé ailleurs, rien n’a été supprimé.`;
}
