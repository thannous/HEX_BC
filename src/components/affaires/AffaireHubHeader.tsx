"use client";

import { deadlineFromInput, formatSubmissionDeadline } from "@/lib/affaires/submission-deadline";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { PROJECT_ICONS } from "./ProjectIconPicker";
import { Plus } from "lucide-react";
import type { ReactNode } from "react";

import { UiText } from "@/components/i18n/ui-copy";
import type { JourneyStageLabel } from "@/components/journey/JourneyPage";
import { NavigationLink as Link } from "@/components/navigation/NavigationFeedback";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import type { AffaireWorkbenchSection } from "@/lib/affaires/hub-panels";
import { AFFAIRE_SECTION_LABELS } from "@/lib/affaires/sections";
import type { AffaireHubVersionSummary } from "@/lib/affaires/server";

import type { AffaireProjectDetailsValues } from "./AffaireProjectDetailsCard";
import { AffairePersistedProjectDetails } from "./AffairePersistedProjectDetails";
import { AffaireAssignment } from "./AffaireAssignment";
import type { PageNavigation } from "@/components/shell/page-navigation";

import { AffairePageHead, factsLine } from "./affaire-page-meta";
import { AffaireSectionsUnderHead } from "./affaire-page-navigation";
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
  /** Null while it is unknown: the dossier could not be read. */
  status: { label: string; variant: "neutral" | "info" | "success" | "warning" } | null;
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

function OverviewActions({ head }: { head: AffaireOverviewHead }) {
  return <>
    {head.onAddDocuments ? <Button variant="outline" size="lg" onClick={head.onAddDocuments}><Plus aria-hidden="true" />Ajouter des pièces</Button> : null}
    {head.estimate ? <Link href={head.estimate.href} className={buttonVariants({ variant: "primary", size: "lg" })}>{head.estimate.label}</Link> : null}
  </>;
}

/**
 * The hub's head, the affaire pages' frame (AffairePageHead). On the overview the trail ends on the affaire's name, its
 * h1, with its status, the interlocutor and the page's actions (« Modifier la fiche » a quiet first one), then its known
 * facts on one line (reference, client, scope, remise date). In the other sections the trail ends on the section's
 * name, with the stage, the version and the interlocutor. The fiche is the overview's: a section offers no « Modifier la
 * fiche ». The hub's sections (with its section switch) stand under the head. Access to the fiche is independent of estimate actions.
 */
export function AffaireHubHeader({
  projectId,
  documents,
  section,
  values,
  stage,
  currentVersion,
  readOnlyReview,
  canEditFiche,
  editing,
  onEditingChange,
  editPortalTarget,
  clientRequest,
  overview,
  interlocutor = null,
  navigation,
}: Readonly<{
  projectId: string;
  documents?: readonly DossierDocument[];
  /** The section on screen: its name is the title, except on the overview, whose title is the affaire's name. */
  section: AffaireWorkbenchSection;
  values: AffaireProjectDetailsValues;
  stage: JourneyStageLabel | undefined;
  currentVersion: Pick<AffaireHubVersionSummary, "versionNumber" | "status"> | null;
  readOnlyReview: boolean;
  canEditFiche?: boolean;
  editing: boolean;
  onEditingChange: (editing: boolean) => void;
  editPortalTarget: HTMLElement | null;
  clientRequest?: { suggestion: string };
  overview?: AffaireOverviewHead;
  /** TI-768: « Prénom Nom », the interlocutor of the offers, said in every section when the affaire has one. */
  interlocutor?: string | null;
  /** The hub's sections, shown under the head where the shell does not show them. */
  navigation?: PageNavigation;
}>) {
  const addressee = interlocutor ? <span data-testid="affaire-interlocutor">À l’attention de {interlocutor}</span> : null;
  // The hub has its own row (with its section switch), never the address's.
  const sections = navigation ? <AffaireSectionsUnderHead navigation={navigation} /> : false;
  const heading = (saved: AffaireProjectDetailsValues, edit: ((variant: "ghost" | "outline") => ReactNode) | null) => {
    if (section !== "overview" || !overview) {
      return (
        <AffairePageHead projectId={projectId} projectName={saved.projectName} title={<UiText value={AFFAIRE_SECTION_LABELS[section]} />} stage={stage}
          context={factsLine([<span key="version" className="typo-data">{affaireVersionLabel(currentVersion)}</span>, addressee])}
          sections={sections} />
      );
    }
    return (
      <AffairePageHead projectId={projectId} projectName={saved.projectName}
        tag={overview.status ? <Badge variant={overview.status.variant}>{overview.status.label}</Badge> : null}
        context={addressee}
        facts={factsLine([
          saved.reference.trim(), saved.clientName.trim(), saved.projectType && PROJECT_ICONS[saved.projectType].label,
          saved.lotName || overview.scope,
          saved.deadline ? <span key="deadline">Remise le <span className="typo-data">{formatSubmissionDeadline(deadlineFromInput(saved.deadline))}</span></span>
            : overview.deadline ? <span key="deadline">Remise à confirmer · {longDate(overview.deadline)}</span> : "Remise à fixer",
        ])}
        actions={<>
          <div className="flex min-w-0 max-w-full flex-col items-end">
            {edit?.("ghost")}
            <AffaireAssignment projectId={projectId} />
          </div>
          <OverviewActions head={!readOnlyReview ? overview : { ...overview, onAddDocuments: undefined }} />
        </>}
        sections={sections} />
    );
  };
  if (canEditFiche ?? !readOnlyReview) {
    return (
      <AffairePersistedProjectDetails
        projectId={projectId}
        documents={documents}
        initialValues={values}
        editing={editing}
        onEditingChange={onEditingChange}
        clientRequest={clientRequest}
        editPortalTarget={editPortalTarget}
        compact
        heading={heading}
      />
    );
  }
  return (
    <>
      {heading(values, null)}
      <p className="affaire-hub-notice" role="note">
        <Badge variant="neutral">Mode revue</Badge>
        <span>Consultation uniquement : les actions d&apos;édition sont réservées aux ingénieurs.</span>
      </p>
    </>
  );
}
