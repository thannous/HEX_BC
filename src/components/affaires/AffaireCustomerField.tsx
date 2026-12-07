"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ContactRound } from "lucide-react";

import { createCustomerAction, getCustomerAction, searchCustomersAction } from "@/app/dashboard/affaires/_actions/customers";
import { AffaireCustomerDialog, type AffaireCustomerDialogOutcome } from "@/components/affaires/AffaireCustomerDialog";
import { Button } from "@/components/ui/button";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { NativeSelect } from "@/components/ui/native-select";
import { StateSign } from "@/components/ui/state-sign";
import {
  customerContactLabel,
  customerContactReach,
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

/** How long the search waits for the typing to pause before it asks the server. */
const SEARCH_DELAY_MS = 250;

function toAffaireContact(contact: CustomerContact): AffaireCustomerContact {
  return {
    id: contact.id, firstName: contact.firstName, lastName: contact.lastName, jobTitle: contact.jobTitle,
    phone: contact.phone, email: contact.email,
  };
}

/** The fiche as the affaire knows it before it is read: its name and, if chosen, its interlocutor. */
function knownCustomer(value: AffaireCustomerSelection): Customer | null {
  if (!value.customerId) return null;
  const contact = value.customerContact;
  return {
    id: value.customerId,
    name: value.clientName,
    contacts: contact ? [{ ...contact, customerId: value.customerId, position: 0 }] : [],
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
 * client » opens the fiche to rename it and to add, edit or remove its interlocutors, saved at once. The choice of the
 * fiche and of the interlocutor is saved with the affaire.
 */
export function AffaireCustomerField({ value, onChange, inputId }: Readonly<{
  value: AffaireCustomerSelection;
  onChange: (next: AffaireCustomerSelection) => void;
  /** The search's id, for the field's label. */
  inputId: string;
}>) {
  const ids = useId();
  const [customer, setCustomer] = useState<Customer | null>(() => knownCustomer(value));
  const [results, setResults] = useState<Customer[]>([]);
  const [searching, setSearching] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  // Each rename of the chosen fiche starts the search again under its new name (the field keeps the text it showed).
  const [renames, setRenames] = useState(0);
  const latest = useRef({ value, onChange });
  latest.current = { value, onChange };
  const searchRun = useRef(0);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const search = (query: string, delay = SEARCH_DELAY_MS) => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    const run = ++searchRun.current;
    setSearching(true);
    searchTimer.current = setTimeout(() => {
      void searchCustomersAction({ query: query.trim().slice(0, 200) })
        .then((result) => {
          if (run !== searchRun.current) return;
          if (result.ok) setResults(result.value);
          else setError(result.message);
        })
        .catch(() => {
          if (run === searchRun.current) setError("La recherche des fiches clients a échoué. Réessayez.");
        })
        .finally(() => {
          if (run === searchRun.current) setSearching(false);
        });
    }, delay);
  };

  // The first list: the fiches that bear the name without fiche, or the first fiches of the tenant. The chosen fiche is
  // read whole, its interlocutors with it.
  useEffect(() => {
    const { value: start } = latest.current;
    search(start.customerId ? "" : start.clientName, 0);
    if (start.customerId) {
      const customerId = start.customerId;
      void getCustomerAction({ customerId }).then((result) => {
        const current = latest.current.value;
        if (!result.ok || current.customerId !== customerId) return;
        setCustomer(result.value);
        const next = selectionOf(result.value, current.customerContactId);
        if (next.clientName !== current.clientName || next.customerContactId !== current.customerContactId
          || JSON.stringify(next.customerContact) !== JSON.stringify(current.customerContact)) latest.current.onChange(next);
      }).catch(() => undefined);
    }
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

  const choose = (next: Customer | null, freeName = "") => {
    setError(null);
    setCustomer(next);
    if (!next) {
      onChange({ clientName: freeName, customerId: null, customerContactId: null, customerContact: null });
      return;
    }
    // The same fiche keeps its interlocutor; another starts without one.
    onChange(selectionOf(next, next.id === value.customerId ? value.customerContactId : null));
  };

  const create = async (name: string) => {
    setCreating(true);
    setError(null);
    try {
      const result = await createCustomerAction({ name });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setResults((current) => [result.value, ...current.filter((entry) => entry.id !== result.value.id)]);
      choose(result.value);
    } catch {
      setError("La création de la fiche client a échoué. Réessayez.");
    } finally {
      setCreating(false);
    }
  };

  /** The fiche as the dialog saved it: its name and its interlocutors, the chosen one kept while it is still there. */
  const applyCustomer = (next: Customer) => {
    if (customer && customer.id === next.id && customer.name !== next.name) setRenames((count) => count + 1);
    setCustomer(next);
    setResults((current) => current.map((entry) => (entry.id === next.id ? next : entry)));
    const current = latest.current.value;
    if (current.customerId === next.id) latest.current.onChange(selectionOf(next, current.customerContactId));
  };

  const closeDialog = ({ addedContactIds }: AffaireCustomerDialogOutcome) => {
    setDialogOpen(false);
    const current = latest.current.value;
    if (!customer || current.customerId !== customer.id || current.customerContactId) return;
    // An interlocutor just added to a fiche without a chosen one becomes the choice.
    const addedId = [...addedContactIds].reverse().find((id) => customer.contacts.some((entry) => entry.id === id));
    if (addedId) latest.current.onChange(selectionOf(customer, addedId));
  };

  const freeName = value.customerId ? "" : value.clientName.trim();
  const noteId = `${ids}-note`;
  const errorId = `${ids}-error`;
  const contactId = `${ids}-contact`;
  const reachId = `${ids}-reach`;
  const chosenContact = customer && value.customerContactId
    ? customer.contacts.find((entry) => entry.id === value.customerContactId) ?? null : null;
  const reach = chosenContact ? customerContactReach(chosenContact) : "";

  return (
    <>
      <div className="affaire-fiche-field">
        <label htmlFor={inputId}>Client</label>
        <Combobox
          key={renames}
          id={inputId}
          options={options}
          value={value.customerId ?? value.clientName}
          allowCustomValue
          onValueChange={(next) => {
            const fiche = known.get(next);
            if (fiche) choose(fiche);
            else choose(null, next);
          }}
          onQueryChange={(query) => search(query)}
          onCreate={(name) => void create(name)}
          createLabel={(name) => `Créer la fiche « ${name} »`}
          placeholder="Rechercher ou créer une fiche"
          emptyMessage="Aucune fiche client"
          loadingMessage={creating ? "Création de la fiche…" : "Recherche…"}
          isLoading={searching || creating}
          disabled={creating}
          aria-describedby={[freeName ? noteId : null, error ? errorId : null].filter(Boolean).join(" ") || undefined}
          aria-invalid={error ? true : undefined}
        />
        {freeName ? (
          <p id={noteId} className="m-0 text-xs text-muted-foreground">
            « {freeName} » n’a pas encore de fiche client : ouvrez la liste pour choisir sa fiche ou la créer.
          </p>
        ) : null}
        {error ? (
          <p id={errorId} className="affaire-fiche-error" role="alert"><StateSign kind="blocking" />{error}</p>
        ) : null}
      </div>
      {customer && value.customerId === customer.id ? (
        <div className="affaire-fiche-field">
          <label htmlFor={contactId}>Interlocuteur du devis</label>
          <div className="flex min-w-0 gap-2">
            <NativeSelect
              id={contactId}
              wrapperClassName="min-w-0 flex-1"
              value={value.customerContactId ?? ""}
              aria-describedby={reach ? reachId : undefined}
              onChange={(event) => onChange(selectionOf(customer, event.target.value || null))}
            >
              <option value="">Aucun</option>
              {customer.contacts.map((contact) => (
                <option key={contact.id} value={contact.id}>{customerContactLabel(contact)}</option>
              ))}
            </NativeSelect>
            <Button type="button" variant="outline" size="lg" className="shrink-0" onClick={() => setDialogOpen(true)}>
              <ContactRound aria-hidden="true" />Fiche client
            </Button>
          </div>
          {reach ? <p id={reachId} className="m-0 text-xs break-words text-muted-foreground">{reach}</p> : null}
          {customer.contacts.length === 0 ? (
            <p className="m-0 text-xs text-muted-foreground">Ajoutez ses interlocuteurs depuis « Fiche client ».</p>
          ) : null}
          {dialogOpen ? (
            <AffaireCustomerDialog customer={customer} open onCustomerChange={applyCustomer} onClose={closeDialog} />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
