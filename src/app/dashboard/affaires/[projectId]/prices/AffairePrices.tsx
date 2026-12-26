"use client";

import { AffairePageHead } from "@/components/affaires/affaire-page-meta";
import { PricesManager } from "@/components/catalogue/PricesManager";

/** The company's supplier prices inside an affaire: the same list, under the affaire's own head. */
export function AffairePrices({ projectId, projectName }: Readonly<{ projectId: string; projectName: string }>) {
  return (
    <PricesManager
      header={({ counts, actions }) => (
        <AffairePageHead projectId={projectId} projectName={projectName} title="Prix fournisseurs de l’entreprise"
          context={counts} actions={actions} />
      )}
    />
  );
}
