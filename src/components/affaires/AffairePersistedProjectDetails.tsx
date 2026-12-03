"use client";

import { useEffect, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { Building2, Pencil } from "lucide-react";

import { updateAffaireProjectMetadataAction } from "@/app/dashboard/affaires/_actions/project";
import {
  AffaireProjectDetailsCard,
  toSiteContactDrafts,
  type AffaireProjectDetailsValues,
  type AffaireSiteContactDraft,
} from "@/components/affaires/AffaireProjectDetailsCard";
import { ProjectIconPicker, type ProjectIconKey } from "@/components/affaires/ProjectIconPicker";
import { Breadcrumbs, type BreadcrumbItem } from "@/components/layout/breadcrumbs";
import { Button } from "@/components/ui/button";
import type { AffaireSiteContact } from "@/lib/affaires/site-contacts";
import { useToast } from "@/components/feedback/toast-provider";

type AffairePersistedProjectDetailsProps = {
  projectId: string;
  initialValues: AffaireProjectDetailsValues;
  /** External control of edit mode */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  editPortalTarget?: HTMLElement | null;
  editBreadcrumbs?: BreadcrumbItem[];
  /** Toolbar slot rendered below the project details (e.g. ActionBar) */
  toolbar?: React.ReactNode;
  compact?: boolean;
  headingContext?: React.ReactNode;
};

function validateProjectName(value: string) {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return "Le nom du projet est obligatoire.";
  }
  if (trimmed.length > 200) {
    return "Le nom du projet ne doit pas dépasser 200 caractères.";
  }
  return null;
}

/** A row with a role or a number but no name cannot be saved; fully empty rows are dropped. */
function siteContactsToSave(
  drafts: readonly AffaireSiteContactDraft[] | undefined,
): { ok: true; contacts: AffaireSiteContact[] } | { ok: false; error: string } {
  const rows = (drafts ?? [])
    .map((draft) => ({ name: draft.name.trim(), role: draft.role.trim(), phone: draft.phone.trim() }))
    .filter((row) => row.name || row.role || row.phone);
  if (rows.some((row) => !row.name)) return { ok: false, error: "Chaque contact sur site a un nom." };
  return {
    ok: true,
    contacts: rows.map((row) => ({ name: row.name, ...(row.role ? { role: row.role } : {}), ...(row.phone ? { phone: row.phone } : {}) })),
  };
}

export function AffairePersistedProjectDetails({
  projectId,
  initialValues,
  editing,
  onEditingChange,
  editPortalTarget,
  editBreadcrumbs,
  toolbar,
  compact = false,
  headingContext,
}: Readonly<AffairePersistedProjectDetailsProps>) {
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const [internalMode, setInternalMode] = useState<"view" | "edit">("view");

  // Support controlled and uncontrolled mode
  const mode = editing !== undefined ? (editing ? "edit" : "view") : internalMode;
  const setMode = (m: "view" | "edit") => {
    setInternalMode(m);
    onEditingChange?.(m === "edit");
  };
  const [savedValues, setSavedValues] =
    useState<AffaireProjectDetailsValues>(initialValues);
  const [draftValues, setDraftValues] =
    useState<AffaireProjectDetailsValues>(initialValues);
  const [projectIcon, setProjectIcon] = useState<ProjectIconKey>("building");
  const [projectNameError, setProjectNameError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    setSavedValues(initialValues);
    setDraftValues(initialValues);
  }, [initialValues]);

  const save = () => {
    const nextError = validateProjectName(draftValues.projectName);
    if (nextError) {
      setProjectNameError(nextError);
      return;
    }
    const contacts = siteContactsToSave(draftValues.siteContacts);
    if (!contacts.ok) {
      setErrorMessage(contacts.error);
      return;
    }

    startTransition(async () => {
      try {
        const result = await updateAffaireProjectMetadataAction({
          projectId,
          projectName: draftValues.projectName,
          clientName: draftValues.clientName || null,
          reference: draftValues.reference || null,
          siteAddress: draftValues.siteAddress || null,
          ...(draftValues.siteContacts !== undefined ? { siteContacts: contacts.contacts } : {}),
        });

        const nextValues = {
          projectName: result.projectName,
          clientName: result.clientName ?? "",
          reference: result.reference ?? "",
          siteAddress: result.siteAddress ?? "",
          ...(draftValues.siteContacts !== undefined ? { siteContacts: toSiteContactDrafts(result.siteContacts) } : {}),
        };

        setSavedValues(nextValues);
        setDraftValues(nextValues);
        setMode("view");
        setErrorMessage(null);
        setProjectNameError(null);
        toast.success({ title: "Affaire mise à jour" });
      } catch (error) {
        setErrorMessage(
          error instanceof Error
            ? error.message
            : "Impossible de mettre à jour l'affaire."
        );
      }
    });
  };

  const cancel = () => {
    setDraftValues(savedValues);
    setProjectNameError(null);
    setErrorMessage(null);
    setMode("view");
  };

  const editButtons = mode === "edit" ? (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="ghost" size="lg" onClick={cancel} disabled={isPending}>
        Annuler
      </Button>
      <Button size="lg" onClick={save} loading={isPending}>
        Enregistrer
      </Button>
    </div>
  ) : null;

  const card = (
    <AffaireProjectDetailsCard
      mode={mode}
      description="Renseignez ou corrigez le contexte projet sans quitter l'affaire."
      values={mode === "view" ? savedValues : draftValues}
      iconKey={projectIcon}
      iconSlot={mode === "edit" ? <ProjectIconPicker value={projectIcon} onChange={setProjectIcon} /> : undefined}
      projectNameError={projectNameError}
      errorMessage={errorMessage}
      footer={mode === "view" ? toolbar : undefined}
      editHeading={compact ? undefined : savedValues.projectName}
      onEdit={mode === "view" ? () => setMode("edit") : undefined}
      onProjectNameChange={(value) => {
        setDraftValues((current) => ({ ...current, projectName: value }));
        if (projectNameError) {
          setProjectNameError(null);
        }
      }}
      onClientNameChange={(value) => {
        setDraftValues((current) => ({ ...current, clientName: value }));
        if (errorMessage) {
          setErrorMessage(null);
        }
      }}
      onSiteAddressChange={(value) => {
        setDraftValues((current) => ({ ...current, siteAddress: value }));
      }}
      onSiteContactsChange={savedValues.siteContacts !== undefined ? (value) => {
        setDraftValues((current) => ({ ...current, siteContacts: value }));
        if (errorMessage) {
          setErrorMessage(null);
        }
      } : undefined}
      onReferenceChange={(value) => {
        setDraftValues((current) => ({ ...current, reference: value }));
        if (errorMessage) {
          setErrorMessage(null);
        }
      }}
    />
  );

  if (!compact) return <>{editButtons}{card}</>;

  const editor = (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:gap-4">
        {editBreadcrumbs && <Breadcrumbs items={editBreadcrumbs} className="flex-1" />}
        {editButtons}
      </div>
      {card}
    </>
  );

  return (
    <>
      <header className="affaire-compact-heading">
        <span className="affaire-heading-icon"><Building2 size={30} aria-hidden="true" /></span>
        <h1>{savedValues.projectName}</h1>
        {headingContext ? <div className="affaire-heading-context">{headingContext}</div> : null}
        <Button className={mode === "edit" ? "invisible" : undefined} variant="ghost" onClick={() => setMode("edit")}>
          <Pencil size={16} aria-hidden="true" />Modifier la fiche
        </Button>
      </header>
      {mode === "edit" && (editPortalTarget ? createPortal(editor, editPortalTarget) : editor)}
    </>
  );
}
