"use client";

import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { AFFAIRE_INTAKE_ACCEPTED_FORMATS_LABEL, AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL } from "@/lib/affaires/intake";

import { JourneyLink } from "./AffaireJourneyPanel";
import { useAffairePieceSources } from "./useAffairePieceSources";

/**
 * The overview's « Pièces reçues » step while the dossier holds no piece: the add action in small, the same sources as
 * the dossier's empty step (the computer, a drop on the step, Google Drive) and the manual path. The full step stays the
 * dossier's.
 */
export function AffaireOverviewAddPieces({ projectId, canAddPieces, manualEstimateHref }: {
  projectId: string;
  /** The member may add pieces to the dossier (never in a director's review). */
  canAddPieces: boolean;
  /** The estimate to go on by hand; null for a member who may not open one. */
  manualEstimateHref: string | null;
}) {
  const sources = useAffairePieceSources(projectId);
  if (!canAddPieces) {
    return <div className="affaire-stage"><h3>Pièces du dossier</h3><p>Aucune pièce n’a encore été ajoutée à l’affaire.</p></div>;
  }
  return (
    <div className="affaire-stage affaire-overview-add" data-active={sources.dragActive || undefined} {...sources.dropTarget}>
      <h3>Ajouter les pièces</h3>
      <p>{sources.dragActive ? "Relâchez pour importer vos pièces." : "Glissez les pièces, un dossier ou un ZIP ici."}</p>
      <div className="affaire-stage-actions">
        <Button size="lg" onClick={sources.openFilePicker}><Plus aria-hidden="true" />Ajouter des pièces</Button>
        {sources.openFolder && <Button variant="outline" size="lg" onClick={sources.openFolder}>Dossier ou ZIP · 2 Gio</Button>}
        <Button variant="outline" size="lg" onClick={sources.openDrive}>Choisir dans Drive</Button>
        {manualEstimateHref ? <JourneyLink href={manualEstimateHref}>Continuer en manuel</JourneyLink> : null}
      </div>
      <p className="typo-data">{AFFAIRE_INTAKE_ACCEPTED_FORMATS_LABEL} · {AFFAIRE_INTAKE_MAX_FILE_SIZE_LABEL} max par fichier</p>
    </div>
  );
}
