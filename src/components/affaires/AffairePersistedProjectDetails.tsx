"use client";

import { deadlineForInput, deadlineFromInput, INVALID_DEADLINE } from "@/lib/affaires/submission-deadline";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { useEffect, useEffectEvent, useRef, useState, useTransition } from "react";
import { createPortal } from "react-dom";
import { Pencil } from "lucide-react";

import { updateAffaireProjectMetadataAction } from "@/app/dashboard/affaires/_actions/project";
import {
  AffaireProjectDetailsCard,
  toSiteContactDrafts,
  type AffaireProjectDetailsValues,
  type AffaireSiteContactDraft,
} from "@/components/affaires/AffaireProjectDetailsCard";
import { ProjectIconPicker } from "@/components/affaires/ProjectIconPicker";
import { Button } from "@/components/ui/button";
import type { AffaireSiteContact } from "@/lib/affaires/site-contacts";
import { useToast } from "@/components/feedback/toast-provider";

type AffairePersistedProjectDetailsProps = {
  projectId: string;
  documents?: readonly DossierDocument[];
  initialValues: AffaireProjectDetailsValues;
  /** External control of edit mode */
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
  editPortalTarget?: HTMLElement | null;
  clientRequest?: { suggestion: string };
  /** Toolbar slot rendered below the project details (e.g. ActionBar) */
  toolbar?: React.ReactNode;
  compact?: boolean;
  /**
   * The compact form's page head, drawn from the saved values (a rename shows at once). `edit` is « Modifier la fiche »:
   * the head places it, or leaves it out where the fiche is not the page's subject.
   */
  heading?: (values: AffaireProjectDetailsValues, edit: (variant: "ghost" | "outline") => React.ReactNode) => React.ReactNode;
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

/** TI-768: the fiche and interlocutor an edit started from, and whether the user changed either. */
type CustomerEdits = {
  start: { customerId: string | null; customerContactId: string | null };
  customer: boolean;
  contact: boolean;
};

function customerEditsFrom(values: AffaireProjectDetailsValues): CustomerEdits {
  return { start: { customerId: values.customerId ?? null, customerContactId: values.customerContactId ?? null }, customer: false,
    contact: false };
}

/**
 * TI-768: the link fields of a save. A fiche changed: the fiche and its interlocutor (none clears it), or no fiche
 * (the name stays as free text). Only the interlocutor changed: it alone. Nothing changed: nothing, the link stays.
 */
function customerFieldsToSave(
  values: AffaireProjectDetailsValues,
  edits: CustomerEdits,
): { customerId?: string | null; customerContactId?: string | null } {
  if (values.customerId === undefined) return {};
  const customerId = values.customerId ?? null;
  const contactId = values.customerContactId ?? null;
  // A change undone in the same edit is no change.
  if (edits.customer && customerId !== edits.start.customerId) {
    return customerId ? { customerId, customerContactId: contactId } : { customerId: null };
  }
  return customerId && (edits.customer || edits.contact) && contactId !== edits.start.customerContactId
    ? { customerContactId: contactId } : {};
}

export function AffairePersistedProjectDetails({
  projectId,
  documents,
  initialValues,
  editing,
  clientRequest,
  onEditingChange,
  editPortalTarget,
  toolbar,
  compact = false,
  heading,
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
  const startEditing = () => {
    setDraftValues(savedValues);
    initialTender.current = savedValues;
    customerEdits.current = customerEditsFrom(savedValues);
    setMode("edit");
  };
  const [savedValues, setSavedValues] =
    useState<AffaireProjectDetailsValues>(initialValues);
  const [draftValues, setDraftValues] =
    useState<AffaireProjectDetailsValues>(initialValues);
  const initialTender = useRef(initialValues);
  const [codeDirty, setCodeDirty] = useState(false);
  const [projectNameError, setProjectNameError] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  // TI-768: whether the user changed the fiche, or its interlocutor, in this edit. The save sends only those: what it
  // leaves out the server keeps, so a colleague's change made meanwhile is not reverted by an unrelated save.
  const customerEdits = useRef<CustomerEdits>(customerEditsFrom(initialValues));

  // The server's values replace the saved ones; what is being typed stays (a change of the fiche client saved from its
  // dialog refreshes the page while the form is open).
  const editingRef = useRef(mode === "edit");
  editingRef.current = mode === "edit";
  useEffect(() => {
    setSavedValues(initialValues);
    if (!editingRef.current) setDraftValues(initialValues);
  }, [initialValues]);

  // A new tab from a purchase order targets the site fields inside the otherwise closed editor.
  const openEditor = useEffectEvent(startEditing);
  const handledClient = useRef<typeof clientRequest>(undefined);
  const showClient = useEffectEvent((suggestion: string) => {
    if (mode === "edit") return;
    startEditing();
    if (suggestion && !savedValues.clientName && !savedValues.customerId) {
      setDraftValues({ ...savedValues, clientName: suggestion });
    }
  });
  useEffect(() => {
    if (!clientRequest || !editPortalTarget || handledClient.current === clientRequest) return;
    if (mode === "view") {
      showClient(clientRequest.suggestion);
      return;
    }
    handledClient.current = clientRequest;
    const field = editPortalTarget.querySelector<HTMLElement>("#details-client");
    field?.focus();
    field?.scrollIntoView?.({ block: "center" });
  }, [clientRequest, editPortalTarget, mode]);
  const siteLinkHandled = useRef(false);
  useEffect(() => {
    if (!compact || !editPortalTarget || siteLinkHandled.current || window.location.hash !== "#details-site-address") return;
    if (mode === "view") {
      openEditor();
      return;
    }
    siteLinkHandled.current = true;
    const address = editPortalTarget.querySelector<HTMLTextAreaElement>("#details-site-address");
    address?.focus();
    address?.scrollIntoView?.({ block: "center" });
  }, [compact, editPortalTarget, mode]);

  const save = () => {
    const nextError = validateProjectName(draftValues.projectName);
    if (nextError) {
      setProjectNameError(nextError);
      return;
    }
    const original = initialTender.current;
    const submissionDeadlineAt = deadlineFromInput(draftValues.deadline ?? "");
    if (submissionDeadlineAt === undefined && draftValues.deadline !== original.deadline) {
      setErrorMessage(INVALID_DEADLINE);
      return;
    }
    const contacts = siteContactsToSave(draftValues.siteContacts);
    if (!contacts.ok) {
      setErrorMessage(contacts.error);
      return;
    }

    startTransition(async () => {
      try {
        const answer = await updateAffaireProjectMetadataAction({
          projectId,
          projectName: draftValues.projectName,
          ...(draftValues.projectType !== original.projectType ? { projectType: draftValues.projectType } : {}),
          ...(draftValues.lotName !== original.lotName ? { lotName: draftValues.lotName || null } : {}),
          ...(draftValues.deadline !== original.deadline ? { submissionDeadlineAt } : {}),
          clientName: draftValues.clientName || null,
          reference: draftValues.reference || null,
          siteAddress: draftValues.siteAddress || null,
          ...(draftValues.siteContacts !== undefined ? { siteContacts: contacts.contacts } : {}),
          // TI-768: the fiche and its interlocutor when the user changed them; no fiche keeps the name as free text.
          ...customerFieldsToSave(draftValues, customerEdits.current),
        });
        if (!answer.ok) {
          setErrorMessage(answer.message);
          return;
        }
        const result = answer.value;

        const nextValues = {
          projectName: result.projectName,
          projectType: result.projectType,
          lotName: result.lotName ?? "",
          deadline: deadlineForInput(result.submissionDeadlineAt),
          clientName: result.clientName ?? "",
          reference: result.reference ?? "",
          estimateReference: draftValues.estimateReference,
          siteAddress: result.siteAddress ?? "",
          ...(draftValues.siteContacts !== undefined ? { siteContacts: toSiteContactDrafts(result.siteContacts) } : {}),
          ...(draftValues.customerId !== undefined
            ? { customerId: result.customerId, customerContactId: result.customerContactId, customerContact: result.customerContact }
            : {}),
        };

        setSavedValues(nextValues);
        setDraftValues(nextValues);
        setMode("view");
        setErrorMessage(null);
        setProjectNameError(null);
        toast.success({ title: "Affaire mise à jour" });
      } catch {
        // The connection was lost: the action's own refusals come back as answers.
        setErrorMessage("Impossible de mettre à jour l'affaire. Vérifiez la connexion et réessayez.");
      }
    });
  };

  const cancel = () => {
    setDraftValues(savedValues);
    setProjectNameError(null);
    setErrorMessage(null);
    setMode("view");
  };

  // The fiche's edit form ends with its two actions, in its card's foot.
  const editButtons = mode === "edit" ? (
    <>
      <Button variant="outline" size="lg" onClick={cancel} disabled={isPending}>
        Annuler
      </Button>
      <Button size="lg" onClick={save} disabled={codeDirty} loading={isPending}>
        Enregistrer
      </Button>
    </>
  ) : null;

  const card = (
    <AffaireProjectDetailsCard
      projectId={projectId}
      documents={savedValues.deadline ? undefined : documents}
      onCodeDirtyChange={setCodeDirty}
      mode={mode}
      description="Renseignez ou corrigez le contexte projet sans quitter l'affaire."
      values={mode === "view" ? savedValues : draftValues}
      iconKey={(mode === "edit" ? draftValues : savedValues).projectType ?? "building"}
      onTenderChange={(changes) => { setDraftValues((current) => ({ ...current, ...changes })); setErrorMessage(null); }}
      iconSlot={mode === "edit" ? <ProjectIconPicker value={draftValues.projectType} onChange={(projectType) => setDraftValues((current) => ({ ...current, projectType }))} /> : undefined}
      projectNameError={projectNameError}
      errorMessage={errorMessage}
      footer={mode === "view" ? toolbar : editButtons}
      editHeading={compact ? undefined : savedValues.projectName}
      onEdit={mode === "view" ? startEditing : undefined}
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
      onCustomerChange={savedValues.customerId !== undefined ? (value, origin) => {
        setDraftValues((current) => {
          if (origin === "user") {
            if (value.customerId !== current.customerId) customerEdits.current.customer = true;
            if (value.customerContactId !== current.customerContactId) customerEdits.current.contact = true;
          }
          return { ...current, ...value };
        });
        if (errorMessage) {
          setErrorMessage(null);
        }
      } : undefined}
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

  if (!compact) return card;

  const edit = (variant: "ghost" | "outline") => (
    <Button className={mode === "edit" ? "invisible" : undefined} variant={variant} size="lg" onClick={startEditing}>
      <Pencil aria-hidden="true" />Modifier la fiche
    </Button>
  );

  return (
    <>
      {heading?.(savedValues, edit)}
      {mode === "edit" && (editPortalTarget ? createPortal(card, editPortalTarget) : card)}
    </>
  );
}
