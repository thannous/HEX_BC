"use client";

import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { HardDriveIcon, MonitorIcon } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Steps } from "@/components/ui/steps";
import {
  AFFAIRE_INTAKE_ACCEPTED_FORMATS_LABEL,
  AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL,
} from "@/lib/affaires/intake";
import "@/components/journey/journey.css";
import "./AffaireEmptyDossierStep.css";
import { cn } from "@/lib/utils";

import { buildAffaireWorkflowSteps } from "./affaire-workflow";
import { useAffairePieceSources } from "./useAffairePieceSources";

// Without any document the dossier is the first unfinished step of the affaire's workflow.
const WORKFLOW = buildAffaireWorkflowSteps({
  hasDocs: false,
  briefConfirmed: false,
  hasDpgf: false,
  hasLines: false,
  approvalStatus: null,
  isSent: false,
});
const STEP_LABEL = `Étape 1 sur ${WORKFLOW.length} · ${WORKFLOW[0].label}`;

export function AffaireEmptyDossierStep({
  projectId,
  manualEstimateHref,
  children,
}: {
  projectId: string;
  manualEstimateHref: string;
  /** Rare follow-ups the flow still offers without any document (e.g. the legacy takeoff). */
  children?: React.ReactNode;
}) {
  const sources = useAffairePieceSources(projectId);
  const isDragActive = sources.dragActive;

  return (
    <section aria-labelledby="empty-dossier-title" className="journey-panel affaire-empty-dossier" {...sources.dropTarget}>
      <header className="journey-panel-heading">
        <h2 id="empty-dossier-title">Ajoutez le dossier de consultation</h2>
        <div><Badge variant="info">{STEP_LABEL}</Badge></div>
      </header>
      <div className="journey-panel-body affaire-empty-dossier-body">
        <div className="affaire-empty-dossier-sources">
          <button
            type="button"
            onClick={sources.openFilePicker}
            aria-label="Sélectionner les fichiers depuis l'ordinateur"
            className="affaire-empty-dossier-drop"
            data-active={isDragActive || undefined}
          >
            <MonitorIcon className="size-6 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
            <span className="affaire-empty-dossier-source">Depuis l&apos;ordinateur</span>
            <span className="text-sm text-muted-foreground">
              {isDragActive ? "Relâchez pour importer vos pièces" : "Glissez les fichiers ici"}
            </span>
            <span className={cn(buttonVariants({ variant: "primary", size: "lg" }), "mt-2")}>
              Sélectionner les fichiers
            </span>
          </button>
          <div className="affaire-empty-dossier-drive">
            <HardDriveIcon className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
            <p className="min-w-0 flex-1">
              <span className="affaire-empty-dossier-source">Depuis Google Drive</span>
            </p>
            {sources.openFolder && <Button type="button" variant="outline" size="lg" onClick={sources.openFolder}>Dossier ou ZIP · 2 Gio</Button>}
            <Button type="button" variant="outline" size="lg" onClick={sources.openDrive}>
              Choisir dans Drive
            </Button>
          </div>
          <p className="typo-data text-muted-foreground">
            Formats : {AFFAIRE_INTAKE_ACCEPTED_FORMATS_LABEL} · {AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL} max par fichier
          </p>
        </div>
        <Steps
          label="Étapes de l'affaire"
          className="affaire-empty-dossier-steps"
          steps={WORKFLOW.map((step, index) => ({ id: step.key, title: step.label, state: index === 0 ? "current" : "upcoming" }))}
        />
      </div>
      <footer className="affaire-empty-dossier-foot">
        <p>Sans documents ? Ouvrez un devis vierge et complétez-le à votre rythme.</p>
        <Link href={manualEstimateHref} className={cn(buttonVariants({ variant: "outline", size: "lg" }), "shrink-0")}>
          Continuer en manuel
        </Link>
      </footer>
      {children ? <div className="journey-panel-body">{children}</div> : null}
    </section>
  );
}
