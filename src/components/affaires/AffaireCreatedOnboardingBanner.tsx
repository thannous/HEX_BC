import Link from "next/link";
import { ArrowRightIcon, XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { NumberedItems } from "@/components/ui/numbered-items";
import "@/components/journey/journey.css";
import "./AffaireCreatedOnboardingBanner.css";

type AffaireCreatedOnboardingBannerProps = {
  onDismiss: () => void;
  onScrollToIntake: () => void;
  onOpenImportFlow: () => void;
  manualEstimateHref: string;
};

/** Right after the creation: the three ways to go on, as numbered items of a « posée » card. */
export function AffaireCreatedOnboardingBanner({
  onDismiss,
  onScrollToIntake,
  onOpenImportFlow,
  manualEstimateHref,
}: AffaireCreatedOnboardingBannerProps) {
  return (
    <section aria-labelledby="affaire-created-title" className="journey-panel affaire-created animate-fade-in">
      <header className="journey-panel-heading">
        <h2 id="affaire-created-title">Affaire créée ! Voici comment continuer</h2>
        <div>
          <Button type="button" variant="ghost" size="icon-lg" onClick={onDismiss} aria-label="Fermer">
            <XIcon aria-hidden="true" />
          </Button>
        </div>
      </header>
      <div className="journey-panel-body">
        <NumberedItems
          label="Comment continuer"
          className="affaire-created-items"
          items={[
            {
              id: "drop",
              title: "Déposez votre dossier",
              sentence: "Les pièces du dossier lancent le cadrage automatique.",
              action: <Button type="button" variant="link" size="sm" onClick={onScrollToIntake}>Déposer<ArrowRightIcon aria-hidden="true" /></Button>,
            },
            {
              id: "manual",
              title: "Continuer en manuel",
              sentence: "Le devis peut commencer sans DPGF. Posez votre base de chiffrage directement.",
              action: <Link href={manualEstimateHref} className="journey-text-action">Ouvrir le devis<ArrowRightIcon size={14} aria-hidden="true" /></Link>,
            },
            {
              id: "dpgf",
              title: "Importer la DPGF",
              sentence: "Pré-remplissez la structure du devis si le bordereau principal est exploitable.",
              action: <Button type="button" variant="link" size="sm" onClick={onOpenImportFlow}>Importer la DPGF<ArrowRightIcon aria-hidden="true" /></Button>,
            },
          ]}
        />
      </div>
    </section>
  );
}
