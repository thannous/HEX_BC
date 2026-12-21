"use client";

import { projectReferenceForDisplay } from "@/lib/estimates/reference";
import { Disclosure } from "@/components/ui/disclosure";
import { SheetCode } from "@/components/SheetCode";
import type { DossierDocument } from "@/lib/affaires/document-triage";
import { ConsultationDeadlineSuggestion } from "./ConsultationDeadlineSuggestion";
import { CreationCode } from "@/components/CreationCode";
import "./AffaireProjectDetailsCard.css";

import { useState } from "react";
import { PencilIcon, Plus, Trash2 } from "lucide-react";

import {
  AffaireCustomerField,
  type AffaireCustomerChangeOrigin,
  type AffaireCustomerSelection,
} from "@/components/affaires/AffaireCustomerField";
import { ProjectIcon, PROJECT_ICONS, type ProjectIconKey } from "@/components/affaires/ProjectIconPicker";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { StateSign } from "@/components/ui/state-sign";
import { Textarea } from "@/components/ui/textarea";
import {
  AFFAIRE_SITE_CONTACT_NAME_MAX,
  AFFAIRE_SITE_CONTACT_PHONE_MAX,
  AFFAIRE_SITE_CONTACT_ROLE_MAX,
  AFFAIRE_SITE_CONTACTS_MAX,
  affaireSiteContactText,
  type AffaireSiteContact,
} from "@/lib/affaires/site-contacts";
import { customerContactLabel, customerContactReach, type AffaireCustomerContact } from "@/lib/customers/contracts";

export type AffaireProjectDetailsValues = {
  projectName: string;
  clientName: string;
  reference: string;
  estimateReference?: string | null;
  projectType?: ProjectIconKey | null;
  lotName?: string;
  /** Local Paris date and time as entered. */
  deadline?: string;
  siteAddress?: string;
  /** TI-691: the people to call on site; rows being typed may be incomplete until they are saved. */
  siteContacts?: AffaireSiteContactDraft[];
  /**
   * TI-768: the fiche client and the interlocutor of the affaire's offers. Given (null for none) where the affaire may
   * be linked to a fiche; left out, the client is a free name (the creation of an affaire).
   */
  customerId?: string | null;
  customerContactId?: string | null;
  customerContact?: AffaireCustomerContact | null;
};

/** « Prénom Nom — Fonction » then how to reach them, one per line: the interlocutor as the affaire shows it. */
export function affaireCustomerContactText(contact: AffaireCustomerContact | null | undefined): string {
  if (!contact) return "";
  return [customerContactLabel(contact), customerContactReach(contact)].filter(Boolean).join("\n");
}

/** A contact row as typed: every field a string, an empty one left out when saved. */
export type AffaireSiteContactDraft = { name: string; role: string; phone: string };

export function toSiteContactDrafts(contacts: readonly AffaireSiteContact[] | undefined): AffaireSiteContactDraft[] {
  return (contacts ?? []).map((contact) => ({ name: contact.name, role: contact.role ?? "", phone: contact.phone ?? "" }));
}

/** The rows of « Contacts sur site »: a name, a role and one number each, added and removed in place. */
function SiteContactsEditor({
  contacts,
  onChange,
}: Readonly<{ contacts: AffaireSiteContactDraft[]; onChange: (next: AffaireSiteContactDraft[]) => void }>) {
  const update = (index: number, patch: Partial<AffaireSiteContactDraft>) =>
    onChange(contacts.map((contact, position) => (position === index ? { ...contact, ...patch } : contact)));
  return (
    <fieldset className="affaire-fiche-field affaire-fiche-wide">
      <legend className="affaire-fiche-label">
        Contacts sur site
      </legend>
      <p className="text-xs text-muted-foreground">
        Pour les livraisons sur le chantier et les bons de commande.
      </p>
      {contacts.length > 0 ? (
        <ul aria-label="Contacts sur site" className="space-y-2">
          {contacts.map((contact, index) => (
            <li key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1.5fr)_auto]">
              <Input
                aria-label={`Nom, contact ${index + 1}`}
                value={contact.name}
                maxLength={AFFAIRE_SITE_CONTACT_NAME_MAX}
                placeholder="Nom"
                onChange={(event) => update(index, { name: event.target.value })}
                className="max-sm:col-span-2"
              />
              <Input
                aria-label={`Rôle, contact ${index + 1}`}
                value={contact.role}
                maxLength={AFFAIRE_SITE_CONTACT_ROLE_MAX}
                placeholder="Rôle (facultatif)"
                onChange={(event) => update(index, { role: event.target.value })}
                className="max-sm:col-span-2"
              />
              <Input
                type="tel"
                aria-label={`Téléphone, contact ${index + 1}`}
                value={contact.phone}
                maxLength={AFFAIRE_SITE_CONTACT_PHONE_MAX}
                placeholder="06 00 00 00 00"
                onChange={(event) => update(index, { phone: event.target.value })}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                aria-label={`Retirer le contact ${index + 1}`}
                onClick={() => onChange(contacts.filter((_, position) => position !== index))}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="md"
        className="w-fit"
        disabled={contacts.length >= AFFAIRE_SITE_CONTACTS_MAX}
        onClick={() => onChange([...contacts, { name: "", role: "", phone: "" }])}
      >
        <Plus aria-hidden="true" />
        Ajouter un contact chantier
      </Button>
    </fieldset>
  );
}

type AffaireProjectDetailsCardProps = {
  mode: "view" | "edit";
  projectId?: string;
  documents?: readonly DossierDocument[];
  onCodeDirtyChange?: (dirty: boolean) => void;
  title?: string;
  description?: string;
  values: AffaireProjectDetailsValues;
  iconKey?: ProjectIconKey;
  /** Override the default icon with a custom slot (e.g. ProjectIconPicker) */
  iconSlot?: React.ReactNode;
  projectNameError?: string | null;
  errorMessage?: string | null;
  onProjectNameChange?: (value: string) => void;
  onClientNameChange?: (value: string) => void;
  onTenderChange?: (changes: Pick<AffaireProjectDetailsValues, "lotName" | "deadline">) => void;
  onSiteAddressChange?: (value: string) => void;
  onReferenceChange?: (value: string) => void;
  onSiteContactsChange?: (value: AffaireSiteContactDraft[]) => void;
  /**
   * TI-768: the « Client » field searches the tenant's fiches client and picks the interlocutor of the offers. Without
   * it, « Client » is a free text (onClientNameChange).
   */
  onCustomerChange?: (value: AffaireCustomerSelection, origin: AffaireCustomerChangeOrigin) => void;
  onEdit?: () => void;
  footer?: React.ReactNode;
  /** Page heading kept while the fiche is edited in place (the view mode renders the h1). */
  editHeading?: string;
  /** Puts the focus in the name on arrival: the creation of an affaire starts there. */
  autoFocusName?: boolean;
  creationDocuments?: React.ReactNode;
};

function renderValue(value: string, fallback: string) {
  return value.trim().length > 0 ? value : fallback;
}

export function AffaireProjectDetailsCard({
  mode,
  projectId,
  documents,
  onCodeDirtyChange,
  values,
  iconKey = "building",
  iconSlot,
  projectNameError,
  errorMessage,
  onProjectNameChange,
  onClientNameChange,
  onReferenceChange,
  onTenderChange,
  onSiteAddressChange,
  onSiteContactsChange,
  onCustomerChange,
  onEdit,
  footer,
  editHeading,
  autoFocusName = false,
  creationDocuments,
}: Readonly<AffaireProjectDetailsCardProps>) {
  const automaticReference = projectReferenceForDisplay(null, values.estimateReference);
  const [savingCustomer, setSavingCustomer] = useState(false);
  if (mode === "edit") {
    // A « posée » card of the synthèse register: labelled 40 px fields on an 8 px rhythm, the name first, the
    // fiche's actions in its foot.
    const details = <>
          {onTenderChange && (
              <div className="affaire-fiche-field">
                <label htmlFor="details-deadline">Remise de l’offre · heure de Paris</label>
                <Input id="details-deadline" type="datetime-local" value={values.deadline ?? ""}
                  min="2000-01-01T00:00" max="9999-12-31T23:59"
                  onChange={(event) => onTenderChange({ deadline: event.target.value })} />
                {projectId && documents && !values.deadline && (
                  <ConsultationDeadlineSuggestion projectId={projectId} documents={documents}
                    onChoose={deadline => onTenderChange({ deadline })} />
                )}
              </div>
          )}
          {projectId && <div className="affaire-fiche-field affaire-fiche-wide">
            <SheetCode onDirtyChange={onCodeDirtyChange} entity={{ id: projectId, kind: "project", name: values.projectName, reference: values.reference === automaticReference ? undefined : values.reference }} />
          </div>}
          {onCustomerChange ? (
            <AffaireCustomerField
              inputId="details-client"
              value={{
                clientName: values.clientName,
                customerId: values.customerId ?? null,
                customerContactId: values.customerContactId ?? null,
                customerContact: values.customerContact ?? null,
              }}
              onChange={onCustomerChange}
              onWritePending={setSavingCustomer}
            />
          ) : (
            <div className="affaire-fiche-field">
              <label htmlFor="details-client">Client</label>
              <Input
                id="details-client"
                value={values.clientName}
                onChange={(e) => onClientNameChange?.(e.target.value)}
                placeholder="Nom du client (optionnel)"
              />
            </div>
          )}
          <div className="affaire-fiche-field">
            <label htmlFor="details-reference">Référence</label>
            <Input
              id="details-reference"
              value={values.reference}
              onChange={(event) => onReferenceChange?.(event.target.value)}
              placeholder="Réf. projet (optionnel)"
              aria-describedby={automaticReference || autoFocusName ? "details-reference-hint" : undefined}
            />
            {automaticReference ? <span id="details-reference-hint" className="text-xs text-muted-foreground">
              {values.reference.trim() !== automaticReference ? <Button type="button" variant="link" className="whitespace-normal text-left text-xs"
                onClick={() => onReferenceChange?.(automaticReference)}>Reprendre le numéro du devis {automaticReference}</Button>
                : "Numéro de devis automatique. Saisissez une autre référence si besoin."}
            </span> : autoFocusName ? <span id="details-reference-hint" className="text-xs text-muted-foreground">
              Si ce champ reste vide, le numéro de devis attribué par Nomenclature sera utilisé.
            </span> : null}
          </div>
          {iconSlot ? (
            <div className="affaire-fiche-field">
              <span aria-hidden="true" className="affaire-fiche-label">Type de projet</span>
              {iconSlot}
            </div>
          ) : null}
    </>;
    return (
      <section className="affaire-fiche-card" aria-label={editHeading ? undefined : "Fiche de l’affaire"}>
        {editHeading ? <h1 className="sr-only">{editHeading}</h1> : null}
        <div className="affaire-fiche-sections">
        <div className="affaire-fiche-fields">
          <div className="affaire-fiche-field affaire-fiche-wide">
            <label htmlFor="details-project-name">
              Nom du projet <span aria-hidden="true" className="text-danger">*</span>
            </label>
            <Input
              id="details-project-name"
              value={values.projectName}
              onChange={(e) => onProjectNameChange?.(e.target.value)}
              placeholder="Ex : Résidence Les Jardins — Lot CVC"
              aria-required="true"
              aria-invalid={projectNameError ? true : undefined}
              aria-describedby={projectNameError ? "details-project-name-error" : undefined}
              autoFocus={autoFocusName}
            />
            {autoFocusName && <CreationCode kind="project" name={values.projectName} reference={values.reference} />}
            {projectNameError && (
              <p id="details-project-name-error" className="affaire-fiche-error" role="alert">
                <StateSign kind="blocking" />{projectNameError}
              </p>
            )}
          </div>
          {onTenderChange && (
              <div className={creationDocuments ? "affaire-fiche-field affaire-fiche-wide" : "affaire-fiche-field"}>
                <label htmlFor="details-lot">Lot à chiffrer</label>
                <Input id="details-lot" value={values.lotName ?? ""} maxLength={120} placeholder="08 · Plomberie"
                  onChange={(event) => onTenderChange({ lotName: event.target.value })} />
              </div>
          )}
          {creationDocuments ? <Disclosure className="affaire-fiche-wide" label="Client, référence et remise de l’offre"
            contentClassName="grid min-w-0 gap-4 pt-2">
            {details}
          </Disclosure> : details}
        </div>
        {creationDocuments}
        {(onSiteAddressChange || onSiteContactsChange) && <div className="affaire-fiche-fields">
          {onSiteAddressChange ? (
            <div className="affaire-fiche-field affaire-fiche-wide">
              <label htmlFor="details-site-address">Adresse du chantier</label>
              <Textarea id="details-site-address" value={values.siteAddress ?? ""}
                onChange={(event) => onSiteAddressChange(event.target.value)}
                maxLength={1000} rows={3} placeholder="Rue, code postal et ville" />
            </div>
          ) : null}
          {onSiteContactsChange ? (
            <SiteContactsEditor contacts={values.siteContacts ?? []} onChange={onSiteContactsChange} />
          ) : null}
        </div>}
        </div>

        {errorMessage ? (
          <p className="affaire-fiche-error" role="alert"><StateSign kind="blocking" />{errorMessage}</p>
        ) : null}

        {footer ? <fieldset className="affaire-fiche-foot" disabled={savingCustomer}>{footer}</fieldset> : null}
      </section>
    );
  }

  const projectTypeLabel = values.projectType === null ? "Type à préciser" : PROJECT_ICONS[iconKey].label;
  const facts = [
    { label: "Client", value: values.clientName, fallback: "Non renseigné", cell: "border-r" },
    { label: "Référence", value: values.reference, fallback: "Non renseignée", cell: "sm:border-r" },
    ...(values.siteAddress !== undefined
      ? [{ label: "Adresse du chantier", value: values.siteAddress, fallback: "Non renseignée", cell: "col-span-2 border-t sm:col-span-1 sm:border-t-0" }]
      : []),
    // TI-768: the interlocutor of the offers, under an affaire linked to a fiche.
    ...(values.customerId
      ? [{
          label: "Destinataire de l’offre",
          value: affaireCustomerContactText(values.customerContact),
          fallback: "Aucun",
          cell: "col-span-2 border-t sm:col-span-3",
        }]
      : []),
    ...(values.siteContacts !== undefined
      ? [{
          label: "Contacts sur site",
          value: values.siteContacts
            .filter((contact) => contact.name.trim())
            .map((contact) => affaireSiteContactText({
              name: contact.name.trim(),
              role: contact.role.trim() || undefined,
              phone: contact.phone.trim() || undefined,
            }))
            .join("\n"),
          fallback: "Aucun",
          cell: "col-span-2 border-t sm:col-span-3",
        }]
      : []),
  ];

  // Laid out like a drawing's title block: identity, ruled facts, then the affaire's actions.
  return (
    <section className="animate-fade-in rounded-card border border-border border-l-4 border-l-brand-accent bg-surface shadow-sm">
      <div className="flex items-start gap-4 px-card pb-4 pt-6">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-control border border-primary/15 bg-primary/5 text-primary sm:size-14">
          <ProjectIcon iconKey={iconKey} size={30} className="shrink-0" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-mono text-micro font-medium uppercase tracking-widest text-muted-foreground">
            Affaire · {projectTypeLabel}
          </p>
          <h1 className="mt-1 line-clamp-3 break-words font-display text-2xl font-semibold tracking-tight text-foreground sm:line-clamp-1 sm:text-3xl">
            {renderValue(values.projectName, "Non renseigné")}
          </h1>
        </div>
        {onEdit ? (
          <Button
            variant="ghost"
            size="md"
            className="-mr-2 size-11 shrink-0 px-0 sm:h-9 sm:w-auto sm:px-4"
            leftIcon={<PencilIcon aria-hidden="true" />}
            onClick={onEdit}
          >
            <span className="sr-only sm:not-sr-only">Modifier la fiche</span>
          </Button>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 border-t border-border sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]">
        {facts.map((fact) => {
          const filled = fact.value.trim().length > 0;
          return (
            <div
              key={fact.label}
              className={`min-w-0 border-border px-card py-4 ${fact.cell}`}
            >
              <dt className="font-mono text-micro font-medium uppercase tracking-widest text-muted-foreground">
                {fact.label}
              </dt>
              <dd
                className={`mt-1 whitespace-pre-line break-words text-sm ${
                  filled ? "font-medium text-foreground" : "italic text-subtle-foreground"
                }`}
              >
                {renderValue(fact.value, fact.fallback)}
              </dd>
            </div>
          );
        })}
      </dl>

      {footer ? (
        <div className="min-w-0 rounded-bl-control rounded-br-control border-t border-border bg-surface-subtle px-card py-section-y">
          {footer}
        </div>
      ) : null}

      {errorMessage ? (
        <Alert variant="danger" className="mx-4 mb-4 sm:mx-6 lg:mx-6">
          <AlertDescription className="text-danger">{errorMessage}</AlertDescription>
        </Alert>
      ) : null}
    </section>
  );
}
