"use client";

import { SheetCode } from "@/components/SheetCode";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { PencilIcon, Plus, Trash2 } from "lucide-react";

import {
  removeCustomerContactAction,
  renameCustomerAction,
  saveCustomerContactAction,
} from "@/app/dashboard/affaires/_actions/customers";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { StateSign } from "@/components/ui/state-sign";
import { TaskDialogContent, TaskSection } from "@/components/ui/task-dialog";
import {
  CUSTOMER_CONTACT_CIVILITIES,
  CUSTOMER_CONTACT_CIVILITY_LABELS,
  CUSTOMER_CONTACT_EMAIL_MAX,
  CUSTOMER_CONTACT_JOB_TITLE_MAX,
  CUSTOMER_CONTACT_NAME_MAX,
  CUSTOMER_CONTACT_PHONE_MAX,
  CUSTOMER_NAME_MAX,
  customerContactLabel,
  customerContactName,
  customerContactReach,
  customerNameSchema,
  saveCustomerContactSchema,
  type Customer,
  type CustomerActionResult,
  type CustomerContact,
} from "@/lib/customers/contracts";

/** What the dialog changed on the fiche while it was open: the interlocutors it added and still holds, in order. */
export type AffaireCustomerDialogOutcome = { addedContactIds: string[] };

type ContactField = "lastName" | "firstName" | "jobTitle" | "phone" | "email";
/** The form's values as typed; `civility` is "" for none (the « Non précisée » choice). */
type ContactDraft = Record<ContactField, string> & { civility: CustomerContact["civility"] | "" };

const CONTACT_FIELDS: { key: ContactField; label: string; max: number; type?: "tel" | "email"; required?: boolean; autoComplete: string }[] = [
  { key: "lastName", label: "Nom", max: CUSTOMER_CONTACT_NAME_MAX, required: true, autoComplete: "family-name" },
  { key: "firstName", label: "Prénom", max: CUSTOMER_CONTACT_NAME_MAX, autoComplete: "given-name" },
  { key: "jobTitle", label: "Fonction", max: CUSTOMER_CONTACT_JOB_TITLE_MAX, autoComplete: "organization-title" },
  { key: "phone", label: "Téléphone", max: CUSTOMER_CONTACT_PHONE_MAX, type: "tel", autoComplete: "tel" },
  { key: "email", label: "E-mail", max: CUSTOMER_CONTACT_EMAIL_MAX, type: "email", autoComplete: "email" },
];

const EMPTY_CONTACT: ContactDraft = { civility: "", lastName: "", firstName: "", jobTitle: "", phone: "", email: "" };

/** The button the focus returns to: « Ajouter un interlocuteur », or one of a row's (« Garder » in its confirmation). */
type FocusTarget = { kind: "add" } | { kind: "edit" | "remove" | "keep"; contactId: string };

function draftOf(contact: CustomerContact): ContactDraft {
  return {
    civility: contact.civility ?? "", lastName: contact.lastName, firstName: contact.firstName ?? "", jobTitle: contact.jobTitle ?? "",
    phone: contact.phone ?? "", email: contact.email ?? "",
  };
}

/** The interlocutor's form: the contract's checks, said under each field, before anything is sent. */
export function ContactForm({ customerId, contact, pending, onSubmit, onCancel }: Readonly<{
  customerId: string;
  /** The interlocutor edited, or none for a new one. */
  contact: CustomerContact | null;
  pending: boolean;
  onSubmit: (draft: ContactDraft) => Promise<string | null>;
  onCancel: () => void;
}>) {
  const ids = useId();
  const [draft, setDraft] = useState<ContactDraft>(() => (contact ? draftOf(contact) : EMPTY_CONTACT));
  const [errors, setErrors] = useState<Partial<Record<ContactField, string>>>({});
  // What a refused submission says at once: how many fields to correct, which ones (each field also says why).
  const [summary, setSummary] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const title = contact ? `Modifier ${customerContactName(contact)}` : "Nouvel interlocuteur";

  const submit = async () => {
    const parsed = saveCustomerContactSchema.safeParse({ customerId, ...(contact ? { contactId: contact.id } : {}), ...draft });
    if (!parsed.success) {
      const next: Partial<Record<ContactField, string>> = {};
      for (const issue of parsed.error.issues) {
        const field = issue.path[0] as ContactField;
        if (CONTACT_FIELDS.some((entry) => entry.key === field)) next[field] ??= issue.message;
      }
      const invalid = CONTACT_FIELDS.filter((field) => next[field.key]);
      setErrors(next);
      setSummary(invalid.length === 1 ? `Un champ à corriger : ${invalid[0].label}.`
        : `${invalid.length} champs à corriger : ${invalid.map((field) => field.label).join(", ")}.`);
      // The first field to correct takes the focus; its message is read with it.
      if (invalid[0]) document.getElementById(`${ids}-${invalid[0].key}`)?.focus();
      return;
    }
    setErrors({});
    setSummary("");
    setFailure(await onSubmit(draft));
  };

  return (
    <form
      aria-label={title}
      className="flex flex-col gap-4 rounded-control border border-border-subtle p-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <p className="m-0 text-sm font-semibold text-foreground">{title}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <label htmlFor={`${ids}-civility`} className="text-sm font-medium text-foreground">Civilité</label>
          <NativeSelect
            id={`${ids}-civility`}
            autoComplete="honorific-prefix"
            value={draft.civility ?? ""}
            disabled={pending}
            onChange={(event) => {
              const value = event.target.value;
              setDraft((current) => ({ ...current, civility: CUSTOMER_CONTACT_CIVILITIES.find((entry) => entry === value) ?? "" }));
            }}
          >
            <option value="">Non précisée</option>
            {CUSTOMER_CONTACT_CIVILITIES.map((entry) => (
              <option key={entry} value={entry}>{CUSTOMER_CONTACT_CIVILITY_LABELS[entry]}</option>
            ))}
          </NativeSelect>
        </div>
        {CONTACT_FIELDS.map((field, index) => {
          const id = `${ids}-${field.key}`;
          const error = errors[field.key];
          return (
            <div key={field.key} className="flex min-w-0 flex-col gap-2">
              <label htmlFor={id} className="text-sm font-medium text-foreground">
                {field.label}{field.required ? <span aria-hidden="true" className="text-danger"> *</span> : null}
              </label>
              <Input
                id={id}
                type={field.type ?? "text"}
                autoComplete={field.autoComplete}
                value={draft[field.key]}
                maxLength={field.max}
                aria-required={field.required ? true : undefined}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? `${id}-error` : undefined}
                autoFocus={index === 0}
                disabled={pending}
                onChange={(event) => {
                  const value = event.target.value;
                  setDraft((current) => ({ ...current, [field.key]: value }));
                  if (error) setErrors((current) => ({ ...current, [field.key]: undefined }));
                }}
              />
              {error ? (
                <p id={`${id}-error`} className="m-0 flex items-center gap-2 text-xs text-danger"><StateSign kind="blocking" />{error}</p>
              ) : null}
            </div>
          );
        })}
      </div>
      <p role="alert" className="sr-only">{summary}</p>
      {failure ? <p role="alert" className="m-0 flex items-center gap-2 text-sm text-danger"><StateSign kind="blocking" />{failure}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={onCancel}>Annuler</Button>
        <Button type="submit" variant="outline" size="lg" loading={pending}>Enregistrer l&apos;interlocuteur</Button>
      </div>
    </form>
  );
}

/**
 * « Fiche client »: the fiche shared by the affaires linked to it, changed at once. Its name, then its interlocutors,
 * added, edited or removed one at a time; each change is saved when it is made, and the fiche as the server answers it
 * goes back to the affaire's form (`onCustomerChange`). Closing tells which interlocutors were added (`onClose`).
 */
export function AffaireCustomerDialog({ customer, open, onCustomerChange, onClose }: Readonly<{
  customer: Customer;
  open: boolean;
  onCustomerChange: (customer: Customer) => void;
  onClose: (outcome: AffaireCustomerDialogOutcome) => void;
}>) {
  const ids = useId();
  const [codeDirty, setCodeDirty] = useState(false);
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState(customer.name);
  const [nameError, setNameError] = useState<string | null>(null);
  // Which interlocutor is being edited ("new" for one being added), and which removal awaits its confirmation.
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [confirmingRemoval, setConfirmingRemoval] = useState<string | null>(null);
  const [removalError, setRemovalError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const added = useRef<string[]>([]);
  // Where the focus goes once the list is drawn again: a form or a confirmation closed takes its button away.
  const [focusTo, setFocusTo] = useState<FocusTarget | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusTo || pending) return;
    const selector = focusTo.kind === "add" ? "[data-contact-action=\"add\"]"
      : `[data-contact-action="${focusTo.kind}"][data-contact-id="${focusTo.contactId}"]`;
    const target = bodyRef.current?.querySelector<HTMLElement>(selector)
      ?? bodyRef.current?.querySelector<HTMLElement>("[data-contact-action=\"add\"]");
    target?.focus();
    setFocusTo(null);
  }, [focusTo, pending]);

  const close = () => {
    const outcome = { addedContactIds: added.current };
    added.current = [];
    setEditing(null);
    setConfirmingRemoval(null);
    setRemovalError(null);
    setNameError(null);
    setStatus("");
    setFocusTo(null);
    onClose(outcome);
  };

  const run = <T,>(action: () => Promise<CustomerActionResult<T>>) => new Promise<CustomerActionResult<T>>((resolve) => {
    startTransition(async () => {
      try {
        resolve(await action());
      } catch {
        resolve({ ok: false, message: "L'opération sur la fiche client a échoué. Réessayez." });
      }
    });
  });

  const rename = async () => {
    const parsed = customerNameSchema.safeParse(name);
    if (!parsed.success) {
      setNameError(parsed.error.issues[0]?.message ?? "Nom invalide.");
      return;
    }
    const result = await run(() => renameCustomerAction({ customerId: customer.id, name: parsed.data }));
    if (!result.ok) {
      setNameError(result.message);
      return;
    }
    setNameError(null);
    setName(result.value.name);
    setStatus(`Fiche renommée « ${result.value.name} ».`);
    onCustomerChange(result.value);
  };

  const saveContact = async (contact: CustomerContact | null, draft: ContactDraft): Promise<string | null> => {
    const result = await run(() => saveCustomerContactAction({
      customerId: customer.id, ...(contact ? { contactId: contact.id } : {}),
      civility: draft.civility, lastName: draft.lastName, firstName: draft.firstName, jobTitle: draft.jobTitle, phone: draft.phone, email: draft.email,
    }));
    if (!result.ok) return result.message;
    const { customer: next, contactId } = result.value;
    if (!contact && !added.current.includes(contactId)) added.current = [...added.current, contactId];
    const saved = next.contacts.find((entry) => entry.id === contactId) ?? null;
    setEditing(null);
    setFocusTo(contact ? { kind: "edit", contactId } : { kind: "add" });
    setStatus(saved ? `${customerContactName(saved)} ${contact ? "enregistré" : "ajouté"}.` : "Interlocuteur enregistré.");
    onCustomerChange(next);
    return null;
  };

  const cancelContact = (contact: CustomerContact | null) => {
    setEditing(null);
    setFocusTo(contact ? { kind: "edit", contactId: contact.id } : { kind: "add" });
  };

  const removeContact = async (contact: CustomerContact) => {
    const result = await run(() => removeCustomerContactAction({ contactId: contact.id }));
    if (!result.ok) {
      setRemovalError(result.message);
      return;
    }
    added.current = added.current.filter((id) => id !== contact.id);
    setConfirmingRemoval(null);
    setRemovalError(null);
    setFocusTo({ kind: "add" });
    setStatus(`${customerContactName(contact)} retiré de la fiche.`);
    onCustomerChange(result.value);
  };

  const nameChanged = name.trim() !== customer.name;
  const contactsTitleId = `${ids}-contacts`;

  return (
    <Dialog
      open={open}
      closeOnOutsidePress={false}
      onOpenChange={(next) => {
        if (!next && !pending) close();
      }}
    >
      {open ? (
        <TaskDialogContent
          title="Fiche client"
          name={`Fiche client « ${customer.name} »`}
          meta={<span className="min-w-0 truncate">{customer.name}</span>}
          bodyLabel="Fiche client"
          showCloseButton={!pending}
          footerNote={status || undefined}
          footerReassurance="Enregistrez chaque modification dans sa section."
          actions={<Button size="lg" disabled={pending || codeDirty} onClick={close}>Terminer</Button>}
        >
          <p className="m-0 text-sm text-muted-foreground" role="note">
            Cette fiche est partagée par toutes les affaires qui y sont liées. Un devis déjà émis garde l&apos;interlocuteur
            de son émission.
          </p>

          <TaskSection id={`${ids}-name`} title="Nom du client">
            <form
              className="flex flex-col gap-2"
              noValidate
              onSubmit={(event) => {
                event.preventDefault();
                void rename();
              }}
            >
              <label htmlFor={`${ids}-name-input`} className="sr-only">Nom du client</label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id={`${ids}-name-input`}
                  className="min-w-0 flex-[1_1_14rem]"
                  value={name}
                  maxLength={CUSTOMER_NAME_MAX}
                  disabled={pending}
                  aria-invalid={nameError ? true : undefined}
                  aria-describedby={nameError ? `${ids}-name-error` : undefined}
                  onChange={(event) => {
                    setName(event.target.value);
                    if (nameError) setNameError(null);
                  }}
                />
                <Button type="submit" variant="outline" size="lg" disabled={pending || !nameChanged}>Renommer</Button>
              </div>
              {nameError ? (
                <p id={`${ids}-name-error`} role="alert" className="m-0 flex items-center gap-2 text-xs text-danger">
                  <StateSign kind="blocking" />{nameError}
                </p>
              ) : null}
            </form>
            <SheetCode onDirtyChange={setCodeDirty} entity={{ kind: "customer", id: customer.id, name }} />
          </TaskSection>

          <TaskSection id={contactsTitleId} title="Interlocuteurs" count={customer.contacts.length}>
            <div ref={bodyRef} className="contents">
              {customer.contacts.length > 0 ? (
                <ul aria-labelledby={contactsTitleId} className="m-0 flex list-none flex-col gap-2 p-0">
                  {customer.contacts.map((contact) => {
                    const label = customerContactName(contact);
                    if (editing === contact.id) {
                      return (
                        <li key={contact.id}>
                          <ContactForm customerId={customer.id} contact={contact} pending={pending}
                            onSubmit={(draft) => saveContact(contact, draft)} onCancel={() => cancelContact(contact)} />
                        </li>
                      );
                    }
                    const reach = customerContactReach(contact);
                    return (
                      <li key={contact.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border-subtle pb-2 last:border-b-0">
                        <div className="min-w-0 flex-[1_1_14rem]">
                          <p className="m-0 text-sm font-medium break-words text-foreground">{customerContactLabel(contact)}</p>
                          {reach ? <p className="m-0 text-sm break-words text-muted-foreground">{reach}</p> : null}
                        </div>
                        {confirmingRemoval === contact.id ? (
                          <div role="group" aria-label={`Retirer ${label}`} aria-describedby={`${ids}-removal-${contact.id}`}
                            className="flex flex-wrap items-center gap-2">
                            <span id={`${ids}-removal-${contact.id}`} className="text-sm text-foreground">
                              Les affaires qui l&apos;ont choisi n&apos;en auront plus.
                            </span>
                            {/* The safe answer takes the focus from « Retirer », with the warning read with it. */}
                            <Button variant="outline" size="lg" disabled={pending} data-contact-action="keep" data-contact-id={contact.id}
                              aria-describedby={`${ids}-removal-${contact.id}`}
                              onClick={() => { setConfirmingRemoval(null); setFocusTo({ kind: "remove", contactId: contact.id }); }}>
                              Garder
                            </Button>
                            <Button variant="danger" size="lg" loading={pending} onClick={() => void removeContact(contact)}>
                              Retirer {label}
                            </Button>
                            {removalError ? (
                              <p role="alert" className="m-0 flex w-full items-center gap-2 text-xs text-danger">
                                <StateSign kind="blocking" />{removalError}
                              </p>
                            ) : null}
                          </div>
                        ) : (
                          <div className="flex gap-2">
                            <Button variant="ghost" size="lg" disabled={pending || editing !== null} aria-label={`Modifier ${label}`}
                              data-contact-action="edit" data-contact-id={contact.id}
                              onClick={() => { setEditing(contact.id); setStatus(""); }}>
                              <PencilIcon aria-hidden="true" />Modifier
                            </Button>
                            <Button variant="ghost" size="lg" disabled={pending || editing !== null} aria-label={`Retirer ${label}`}
                              data-contact-action="remove" data-contact-id={contact.id}
                              onClick={() => {
                                setConfirmingRemoval(contact.id);
                                setRemovalError(null);
                                setStatus("");
                                setFocusTo({ kind: "keep", contactId: contact.id });
                              }}>
                              <Trash2 aria-hidden="true" />Retirer
                            </Button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : editing !== "new" ? (
                <p className="m-0 text-sm text-muted-foreground">Aucun interlocuteur sur cette fiche.</p>
              ) : null}
              {editing === "new" ? (
                <ContactForm customerId={customer.id} contact={null} pending={pending}
                  onSubmit={(draft) => saveContact(null, draft)} onCancel={() => cancelContact(null)} />
              ) : (
                <Button variant="outline" size="lg" className="w-fit" disabled={pending || editing !== null} data-contact-action="add"
                  onClick={() => { setEditing("new"); setConfirmingRemoval(null); setStatus(""); }}>
                  <Plus aria-hidden="true" />Ajouter un interlocuteur
                </Button>
              )}
            </div>
          </TaskSection>
        </TaskDialogContent>
      ) : null}
    </Dialog>
  );
}
