"use client";

import { CreationCode } from "@/components/CreationCode";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ContactRound } from "lucide-react";

import { saveCustomerContactAction, createCustomerAction, getCustomerAction, searchCustomersAction } from "@/app/dashboard/affaires/_actions/customers";
import { ContactForm, AffaireCustomerDialog, type AffaireCustomerDialogOutcome } from "@/components/affaires/AffaireCustomerDialog";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { NativeSelect } from "@/components/ui/native-select";
import { StateSign } from "@/components/ui/state-sign";
import {
  customerContactLabel,
  customerContactReach,
  normalizedCustomerName,
  type AffaireCustomerContact,
  type Customer,
  type CustomerContact,
} from "@/lib/customers/contracts";

/** The affaire's client as the fiche of the affaire holds it while it is typed (TI-768). */
export type AffaireCustomerSelection = {
  /** The fiche's name when one is chosen; otherwise a name without fiche, or "" for no client. */
  clientName: string;
  customerId: string | null;
  customerContactId: string | null;
  /** The chosen interlocutor, as the affaire shows it. */
  customerContact: AffaireCustomerContact | null;
};

/**
 * Why the selection changes: a choice or an edit of the user (`"user"`), or the fiche as the server reads it again
 * (`"sync"`: read as the field opens, renamed or an interlocutor removed from « Fiche client »). Only the user's changes
 * are saved with the affaire; the others are already the server's.
 */
export type AffaireCustomerChangeOrigin = "user" | "sync";

/** How long the search waits for the typing to pause before it asks the server. */
const SEARCH_DELAY_MS = 250;
const READ_FAILURE = "La fiche client n’a pas pu être lue. Réessayez.";

function toAffaireContact(contact: CustomerContact): AffaireCustomerContact {
  return {
    id: contact.id, firstName: contact.firstName, lastName: contact.lastName, jobTitle: contact.jobTitle,
    phone: contact.phone, email: contact.email,
  };
}

/**
 * A fiche seen in this edit, and whether it is whole: the search, the read, the creation and « Fiche client » give all
 * its interlocutors; the affaire alone knows only its name and its chosen interlocutor.
 */
type SeenFiche = { customer: Customer; whole: boolean };

/** Keeps a fiche seen; one known whole stays whole until a whole one replaces it. */
function remember(seen: Map<string, SeenFiche>, entry: Customer, whole: boolean) {
  if (!whole && seen.get(entry.id)?.whole) return;
  seen.set(entry.id, { customer: entry, whole });
}

/** The fiche as the affaire knows it before it is read: its name and, if chosen, its interlocutor. */
function knownCustomer(value: AffaireCustomerSelection): Customer | null {
  if (!value.customerId) return null;
  const contact = value.customerContact;
  return {
    id: value.customerId,
    name: value.clientName,
    contacts: contact ? [{ ...contact, civility: null, customerId: value.customerId, position: 0 }] : [],
  };
}

/** The selection with this fiche and this interlocutor (none when it is not, or no longer, one of the fiche's). */
function selectionOf(customer: Customer, contactId: string | null): AffaireCustomerSelection {
  const contact = contactId ? customer.contacts.find((entry) => entry.id === contactId) ?? null : null;
  return {
    clientName: customer.name,
    customerId: customer.id,
    customerContactId: contact?.id ?? null,
    customerContact: contact ? toAffaireContact(contact) : null,
  };
}

/**
 * « Client » of the affaire's fiche: a search of the tenant's fiches client, which offers to create the fiche of a name
 * no fiche bears. A name without fiche (an affaire saved before fiches, or typed and left) stays the affaire's client,
 * as it is, with a note that says so; the search then offers its fiche or its creation. Emptied, the affaire has no
 * client. Once a fiche is chosen, « Interlocuteur du devis » picks one of its interlocutors, or none, and « Fiche
 * client » opens the fiche to rename it and to add, edit or remove its interlocutors, saved at once, once the fiche is
 * read. The choice of the fiche and of the interlocutor is saved with the affaire.
 *
 * Nothing changes the client without a choice or an edit: with a fiche, a text typed then left, or Escape, puts the
 * fiche back (switching to a name without fiche starts by emptying the field, and Escape then brings the fiche back with
 * its interlocutor, even when the search no longer lists it); without one, leaving keeps the text typed as the name, and
 * Escape puts back the name it had. A fiche's id is never taken for a name.
 */
export function AffaireCustomerField({ value, onChange, inputId, onWritePending }: Readonly<{
  onWritePending?: (pending: boolean) => void;
  value: AffaireCustomerSelection;
  onChange: (next: AffaireCustomerSelection, origin: AffaireCustomerChangeOrigin) => void;
  /** The search's id, for the field's label. */
  inputId: string;
}>) {
  const ids = useId();
  const [customer, setCustomer] = useState<Customer | null>(() => knownCustomer(value));
  const [results, setResults] = useState<Customer[]>([]);
  const [searching, setSearching] = useState(false);
  const [creating, setCreating] = useState(false);
  // A refused creation, the last search's failure, and the read of the chosen fiche (its id once read whole).
  const [error, setError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [readId, setReadId] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // Each rename of the chosen fiche starts the search again under its new name (the field keeps the text it showed).
  const [renames, setRenames] = useState(0);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const searchRun = useRef(0);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initial = knownCustomer(value);
  // Every fiche this edit has seen, by id. An option's value is a fiche's id: it names the fiche it was seen with, even
  // once a later search no longer lists it (UI SDK puts back the value an Escape restores, a list ago or more).
  const seen = useRef(new Map<string, SeenFiche>(initial ? [[initial.id, { customer: initial, whole: false }]] : []));
  // The fiche last chosen, whole as last read, and its interlocutor: emptying the field then Escape brings both back.
  const lastLinked = useRef<{ customer: Customer; contactId: string | null } | null>(
    initial ? { customer: initial, contactId: value.customerContactId } : null);
  useEffect(() => {
    if (customer && value.customerId === customer.id) lastLinked.current = { customer, contactId: value.customerContactId };
  }, [customer, value.customerId, value.customerContactId]);

  /** The fiche an option's value names: as last read whole, else the one last chosen as the affaire knew it; else none. */
  const ficheOf = (id: string): SeenFiche | null => {
    const entry = seen.current.get(id) ?? null;
    if (entry?.whole) return entry;
    const linked = lastLinked.current;
    return linked?.customer.id === id ? { customer: linked.customer, whole: false } : entry;
  };

  const search = (query: string, delay = SEARCH_DELAY_MS) => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const run = ++searchRun.current;
    setSearching(true);
    searchTimer.current = setTimeout(() => {
      void searchCustomersAction({ query: query.trim().slice(0, 200) })
        .then((result) => {
          if (run !== searchRun.current) return;
          if (result.ok) {
            for (const entry of result.value) remember(seen.current, entry, true);
            setResults(result.value);
            setSearchError(null);
          } else setSearchError(result.message);
        })
        .catch(() => {
          if (run === searchRun.current) setSearchError("La recherche des fiches clients a échoué. Réessayez.");
        })
        .finally(() => {
          if (run === searchRun.current) setSearching(false);
        });
    }, delay);
  };

  /** Reads the chosen fiche whole, its interlocutors with it; « Fiche client » waits for it. */
  const readFiche = (customerId: string) => {
    setReadError(null);
    void getCustomerAction({ customerId }).then((result) => {
      // Read whole, the fiche comes back whole if the field emptied in the meantime brings it back.
      if (result.ok) remember(seen.current, result.value, true);
      const current = latest.current.value;
      if (current.customerId !== customerId) return;
      if (!result.ok) {
        setReadError(result.message);
        return;
      }
      setCustomer(result.value);
      setReadId(result.value.id);
      const next = selectionOf(result.value, current.customerContactId);
      if (next.clientName !== current.clientName || next.customerContactId !== current.customerContactId
        || JSON.stringify(next.customerContact) !== JSON.stringify(current.customerContact)) latest.current.onChange(next, "sync");
    }).catch(() => {
      if (latest.current.value.customerId === customerId) setReadError(READ_FAILURE);
    });
  };

  // The first list: the fiches that bear the name without fiche, or the first fiches of the tenant; and the chosen fiche.
  useEffect(() => {
    const { value: start } = latest.current;
    search(start.customerId ? "" : start.clientName, 0);
    if (start.customerId) readFiche(start.customerId);
    return () => {
      searchRun.current += 1;
      if (searchTimer.current) clearTimeout(searchTimer.current);
    };
    // The field reads its fiche once, as it opens; later changes come from its own choices.
  }, []);

  const known = useMemo(() => {
    const byId = new Map<string, Customer>();
    for (const entry of results) byId.set(entry.id, entry);
    if (customer) byId.set(customer.id, customer);
    return byId;
  }, [customer, results]);
  const options = useMemo<ComboboxOption[]>(
    () => [...known.values()].map((entry) => ({ value: entry.id, label: entry.name })),
    [known],
  );

  /** A fiche whole is read already; one the affaire alone knew (put back before its read answered) is read now. */
  const choose = (next: SeenFiche | null, freeName = "") => {
    setError(null);
    setReadError(null);
    setCustomer(next?.customer ?? null);
    if (!next) {
      onChange({ clientName: freeName, customerId: null, customerContactId: null, customerContact: null }, "user");
      return;
    }
    const { customer: fiche, whole } = next;
    if (whole) setReadId(fiche.id);
    else readFiche(fiche.id);
    // The same fiche keeps its interlocutor, also when it comes back after the field was emptied; another starts without.
    const kept = lastLinked.current?.customer.id === fiche.id ? lastLinked.current.contactId : null;
    onChange(selectionOf(fiche, kept), "user");
  };

  const create = async (name: string) => {
    // The base keeps one fiche per name, whatever its case and spaces: a fiche listed under that name is the one meant.
    const sameName = [...known.values()].find((entry) => normalizedCustomerName(entry.name) === normalizedCustomerName(name));
    if (sameName) {
      choose(ficheOf(sameName.id) ?? { customer: sameName, whole: false });
      return;
    }
    setCreating(true);
    onWritePending?.(true);
    setError(null);
    try {
      const result = await createCustomerAction({ name });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      remember(seen.current, result.value, true);
      setResults((current) => [result.value, ...current.filter((entry) => entry.id !== result.value.id)]);
      choose({ customer: result.value, whole: true });
    } catch {
      setError("La création de la fiche client a échoué. Réessayez.");
    } finally {
      setCreating(false);
      onWritePending?.(false);
    }
  };

  /** The fiche as the dialog saved it: its name and its interlocutors, the chosen one kept while it is still there. */
  const applyCustomer = (next: Customer) => {
    if (customer && customer.id === next.id && customer.name !== next.name) setRenames((count) => count + 1);
    remember(seen.current, next, true);
    setCustomer(next);
    setResults((current) => current.map((entry) => (entry.id === next.id ? next : entry)));
    const current = latest.current.value;
    if (current.customerId === next.id) latest.current.onChange(selectionOf(next, current.customerContactId), "sync");
  };

  const closeDialog = ({ addedContactIds }: AffaireCustomerDialogOutcome) => {
    setDialogOpen(false);
    const current = latest.current.value;
    if (!customer || current.customerId !== customer.id || current.customerContactId) return;
    // The affaire had no interlocutor: the first one added while the fiche was open, still on it, becomes the choice.
    const addedId = addedContactIds.find((id) => customer.contacts.some((entry) => entry.id === id));
    if (addedId) latest.current.onChange(selectionOf(customer, addedId), "user");
  };

  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [savingContact, setSavingContact] = useState(false);
  const freeName = value.customerId ? "" : value.clientName.trim();
  const noteId = `${ids}-note`;
  const errorId = `${ids}-error`;
  const fieldError = error ?? searchError;
  const contactId = `${ids}-contact`;
  const reachId = `${ids}-reach`;
  const readErrorId = `${ids}-read-error`;
  const ficheRead = customer !== null && readId === customer.id;
  const chosenContact = customer && value.customerContactId
    ? customer.contacts.find((entry) => entry.id === value.customerContactId) ?? null : null;
  const reach = chosenContact ? customerContactReach(chosenContact) : "";

  return (
    <>
      {/* Its row's whole width, as « Interlocuteur du devis » under it: the fiche and its interlocutor read in full. */}
      <div className="affaire-fiche-field affaire-fiche-wide">
        <label htmlFor={inputId}>Client</label>
        <Combobox
          key={renames}
          id={inputId}
          options={options}
          value={value.customerId ?? value.clientName}
          // A name without fiche is a text: what is typed and left stays. A fiche is a choice: only another choice, or
          // the field emptied, changes it.
          allowCustomValue={!value.customerId}
          onValueChange={(next) => {
            if (next === "") {
              choose(null);
              return;
            }
            // An option's value is a fiche's id, never a client's name: a value is a fiche when it names one seen in this
            // edit, else a name typed, and only where a name is allowed (no fiche chosen).
            const fiche = ficheOf(next);
            if (fiche) choose(fiche);
            else if (!value.customerId) choose(null, next);
          }}
          onQueryChange={(query) => search(query)}
          // As the server searches and as the base keeps names unique: « scilespins » finds « SCI Les Pins », and is it.
          ignoreSpaces
          onCreate={(name) => void create(name)}
          createLabel={(name) => <>{`Créer la fiche « ${name} »`}<CreationCode kind="customer" name={name} /></>}
          placeholder="Rechercher ou créer une fiche"
          emptyMessage="Aucune fiche client"
          loadingMessage={creating ? "Création de la fiche…" : "Recherche…"}
          isLoading={searching || creating}
          disabled={creating || savingContact}
          aria-describedby={[freeName ? noteId : null, fieldError ? errorId : null].filter(Boolean).join(" ") || undefined}
          aria-invalid={fieldError ? true : undefined}
        />
        {freeName ? (
          <p id={noteId} className="m-0 text-xs text-muted-foreground">
            Nom seul · <Button type="button" variant="link" size="sm" className="font-medium text-primary underline" disabled={creating}
              onClick={() => void create(freeName)}>Créer ou lier la fiche client</Button>
          </p>
        ) : null}
        {fieldError ? (
          <p id={errorId} className="affaire-fiche-error" role="alert"><StateSign kind="blocking" />{fieldError}</p>
        ) : null}
      </div>
      {customer && value.customerId === customer.id ? (
        // Wide, the list shows « Prénom Nom — Fonction » whole; « Fiche client » goes under it on a narrow card.
        <div className="affaire-fiche-field affaire-fiche-wide">
          <label htmlFor={contactId}>Destinataire de l’offre</label>
          <p className="m-0 text-xs text-muted-foreground">Fiche client sélectionnée · Le lien sera enregistré avec l’affaire.</p>
          <div className="flex min-w-0 flex-wrap gap-2">
            <NativeSelect
              id={contactId}
              disabled={savingContact}
              wrapperClassName="min-w-0 flex-[1_1_16rem]"
              value={value.customerContactId ?? ""}
              aria-describedby={[reach ? reachId : null, readError ? readErrorId : null].filter(Boolean).join(" ") || undefined}
              onChange={(event) => onChange(selectionOf(customer, event.target.value || null), "user")}
            >
              <option value="">Aucun</option>
              {customer.contacts.map((contact) => (
                <option key={contact.id} value={contact.id}>{customerContactLabel(contact)}</option>
              ))}
            </NativeSelect>
            {addingFor !== customer.id && <Button type="button" variant="outline" size="lg" disabled={!ficheRead}
              onClick={() => setAddingFor(customer.id)}>Ajouter un destinataire</Button>}
            <Button type="button" variant="outline" size="lg" className="shrink-0" disabled={!ficheRead || savingContact}
              loading={!ficheRead && !readError} onClick={() => setDialogOpen(true)}>
              <ContactRound aria-hidden="true" />Fiche client
            </Button>
          </div>
          {reach ? <p id={reachId} className="m-0 text-xs break-words text-muted-foreground">{reach}</p> : null}
          {addingFor === customer.id && (
            <>
              <p className="m-0 text-xs text-muted-foreground">Cet ajout sera enregistré dans la fiche partagée du client.</p>
              <ContactForm customerId={customer.id} contact={null} pending={savingContact}
                onCancel={() => setAddingFor(null)}
                onSubmit={async (draft) => {
                  setSavingContact(true);
                  onWritePending?.(true);
                  try {
                    const result = await saveCustomerContactAction({ customerId: customer.id, ...draft });
                    if (!result.ok) return result.message;
                    const { customer: next, contactId: added } = result.value;
                    remember(seen.current, next, true);
                    setCustomer(next);
                    setResults((rows) => [next, ...rows.filter((row) => row.id !== next.id)]);
                    onChange(selectionOf(next, added), "user");
                    setAddingFor(null);
                    return null;
                  } catch {
                    return "Impossible d’ajouter le destinataire. Réessayez.";
                  } finally {
                    setSavingContact(false);
                    onWritePending?.(false);
                  }
                }}
              />
            </>
          )}
          {readError ? (
            <div className="flex flex-wrap items-center gap-2">
              <p id={readErrorId} className="affaire-fiche-error" role="alert"><StateSign kind="blocking" />{readError}</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => readFiche(customer.id)}>Réessayer</Button>
            </div>
          ) : null}
          {dialogOpen ? (
            <AffaireCustomerDialog customer={customer} open onCustomerChange={applyCustomer} onClose={closeDialog} />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
