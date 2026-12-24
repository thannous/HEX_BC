/** What the server did with a chantier asked for deletion (deleteDeliverySite in src/lib/catalogue/delivery-sites.ts). */
export type SiteDeletionMode = "deleted" | "archived";

/** The question asked before the request. It promises only what the server may do: an order can appear meanwhile. */
export function siteDeletionPrompt(name: string, linkedOrdersCount: number) {
  if (linkedOrdersCount > 0) {
    return {
      title: `Archiver le chantier « ${name} » ?`,
      description: `${linkedOrdersCount > 1
        ? `${linkedOrdersCount} bons de commande y sont liés : ils sont conservés, brouillons compris.`
        : "1 bon de commande y est lié : il est conservé."} Le chantier ne sera plus proposé dans les nouveaux bons. Vous pourrez le restaurer.`,
      confirmLabel: "Archiver",
    };
  }
  return {
    title: `Supprimer le chantier « ${name} » ?`,
    description: "Aucun bon de commande trouvé pour ce chantier. Il sera supprimé définitivement, ou archivé s’il est encore utilisé.",
    confirmLabel: "Supprimer",
    tone: "danger" as const,
  };
}

/** What the page says once the server answered: what it did, and why when it is not what was asked. */
export function siteDeletionOutcome(name: string, mode: SiteDeletionMode, asked: "delete" | "archive") {
  if (mode === "deleted") return `Chantier « ${name} » supprimé.`;
  return asked === "archive"
    ? `Chantier « ${name} » archivé. Ses bons de commande sont conservés.`
    : `Chantier « ${name} » archivé, et non supprimé : un bon de commande l’utilise encore.`;
}
