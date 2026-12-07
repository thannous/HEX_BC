"use client";

import { Plus } from "lucide-react";

import { JourneyPageHeader, type JourneyStageLabel } from "@/components/journey/JourneyPage";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import type { AffaireHubVersionSummary } from "@/lib/affaires/server";

import type { AffaireProjectDetailsValues } from "./AffaireProjectDetailsCard";
import { AffairePersistedProjectDetails, affaireMetaLine } from "./AffairePersistedProjectDetails";
import { longDate } from "./AffaireOverview.model";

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

/** The overview's head, as the board: the affaire's status, its scope and its remise date, and the page's two actions. */
export type AffaireOverviewHead = {
  status: { label: string; variant: "neutral" | "info" | "success" | "warning" };
  /** The lots of the brief: « Plomberie sanitaire, R+1 ». */
  scope: string | null;
  /** The remise date the dossier states. */
  deadline: string | null;
  /** « Ouvrir le chiffrage » (the current version), « Créer le chiffrage » (the first one, for a member who may create
   *  it), or nothing. */
  estimate: { label: string; href: string } | null;
  /** Opens the dossier's drawer on its upload; absent when the member cannot add pieces. */
  onAddDocuments?: () => void;
};

function OverviewStatusLine({ head }: { head: AffaireOverviewHead }) {
  return (
    <span className="affaire-overview-status">
      <Badge variant={head.status.variant}>{head.status.label}</Badge>
      {head.scope ? <span>{head.scope}</span> : null}
      {head.deadline ? <span>Remise le <span className="typo-data">{longDate(head.deadline)}</span></span> : null}
    </span>
  );
}

function OverviewActions({ head }: { head: AffaireOverviewHead }) {
  return <>
    {head.onAddDocuments ? <Button variant="outline" size="lg" onClick={head.onAddDocuments}><Plus aria-hidden="true" />Ajouter des pièces</Button> : null}
    {head.estimate ? <Link href={head.estimate.href} className={buttonVariants({ variant: "primary", size: "lg" })}>{head.estimate.label}</Link> : null}
  </>;
}

/**
 * The hub's heading, the same in every section: meta line, the affaire's name, its stage and its version, and
 * « Modifier la fiche ». On the overview, as the board: the status line (status, scope, remise date) and the page's
 * actions, « Modifier la fiche » kept as a quiet first one. A director reads the affaire: no edit, and the review mode
 * said under it.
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
  overview,
  interlocutor = null,
}: Readonly<{
  projectId: string;
  values: AffaireProjectDetailsValues;
  stage: JourneyStageLabel | undefined;
  currentVersion: Pick<AffaireHubVersionSummary, "versionNumber" | "status"> | null;
  readOnlyReview: boolean;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  editPortalTarget: HTMLElement | null;
  overview?: AffaireOverviewHead;
  /** TI-768: « Prénom Nom », the interlocutor of the offers, said in every section when the affaire has one. */
  interlocutor?: string | null;
}>) {
  const state = overview ? <OverviewStatusLine head={overview} /> : <span className="typo-data">{affaireVersionLabel(currentVersion)}</span>;
  const context = interlocutor
    ? <span className="affaire-hub-context">{state}<span data-testid="affaire-interlocutor">À l’attention de {interlocutor}</span></span>
    : state;
  if (!readOnlyReview) {
    return (
      <AffairePersistedProjectDetails
        projectId={projectId}
        initialValues={values}
        editing={editing}
        onEditingChange={onEditingChange}
        editPortalTarget={editPortalTarget}
        compact
        stage={overview ? undefined : stage}
        headingContext={context}
        metaWithoutClient={Boolean(overview)}
        headingActions={overview ? <OverviewActions head={overview} /> : undefined}
      />
    );
  }
  return (
    <>
      <JourneyPageHeader meta={affaireMetaLine(overview ? { ...values, clientName: "" } : values)} title={values.projectName}
        stage={overview ? undefined : stage} context={context}
        actions={overview ? <OverviewActions head={{ ...overview, onAddDocuments: undefined }} /> : undefined} />
      <p className="affaire-hub-notice" role="note">
        <Badge variant="neutral">Mode revue</Badge>
        <span>Consultation uniquement : les actions d&apos;édition sont réservées aux ingénieurs.</span>
      </p>
    </>
  );
}
