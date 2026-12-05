"use client";

import { JourneyPageHeader, type JourneyStageLabel } from "@/components/journey/JourneyPage";
import { Badge } from "@/components/ui/badge";
import type { AffaireHubVersionSummary } from "@/lib/affaires/server";

import type { AffaireProjectDetailsValues } from "./AffaireProjectDetailsCard";
import { AffairePersistedProjectDetails, affaireMetaLine } from "./AffairePersistedProjectDetails";

const VERSION_STATUS_LABELS: Record<string, string> = {
  draft: "Brouillon",
  accepted: "Accepté",
  sent: "Envoyé",
  sending: "Envoi en cours",
};

/** « V1 · Brouillon »: the current version and its state, « Aucun devis » before the first one. */
export function affaireVersionLabel(version: Pick<AffaireHubVersionSummary, "versionNumber" | "status"> | null) {
  return version ? `V${version.versionNumber} · ${VERSION_STATUS_LABELS[version.status] ?? "Archivé"}` : "Aucun devis";
}

/**
 * The hub's heading, the same in every section: meta line, the affaire's name, its stage and its version, and
 * « Modifier la fiche ». A director reads the affaire: no action, and the review mode said under it.
 */
export function AffaireHubHeader({
  projectId,
  values,
  stage,
  currentVersion,
  readOnlyReview,
  editing,
  onEditingChange,
  editPortalTarget,
}: Readonly<{
  projectId: string;
  values: AffaireProjectDetailsValues;
  stage: JourneyStageLabel | undefined;
  currentVersion: Pick<AffaireHubVersionSummary, "versionNumber" | "status"> | null;
  readOnlyReview: boolean;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  editPortalTarget: HTMLElement | null;
}>) {
  const version = <span className="typo-data">{affaireVersionLabel(currentVersion)}</span>;
  if (!readOnlyReview) {
    return (
      <AffairePersistedProjectDetails
        projectId={projectId}
        initialValues={values}
        editing={editing}
        onEditingChange={onEditingChange}
        editPortalTarget={editPortalTarget}
        compact
        stage={stage}
        headingContext={version}
      />
    );
  }
  return (
    <>
      <JourneyPageHeader meta={affaireMetaLine(values)} title={values.projectName} stage={stage} context={version} />
      <p className="affaire-hub-notice" role="note">
        <Badge variant="neutral">Mode revue</Badge>
        <span>Consultation uniquement : les actions d&apos;édition sont réservées aux ingénieurs.</span>
      </p>
    </>
  );
}
