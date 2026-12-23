"use client";

import { SheetCode, useCategoryCodes } from "@/components/SheetCode";
import { CreationCode } from "@/components/CreationCode";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { BriefcaseIcon, PencilIcon, PlusIcon, RotateCwIcon, SearchIcon, TrashIcon } from "lucide-react";

import { fetchApi } from "@/components/catalogue/api";
import { ReferentielFormField } from "@/components/catalogue/ReferentielFormField";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { EmptyState, EmptyTableRow } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageTabs } from "@/components/layout/page-tabs";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { REFERENTIEL_TABS, REFERENTIEL_TABS_LABEL } from "@/lib/navigation/section-tabs";
import { NotFilled } from "@/components/ui/not-filled";
import { RegisterCard, RegisterTableScroll } from "@/components/ui/register-card";
import { registerColumnTells } from "@/components/ui/register-columns";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { plural } from "@/lib/text/plural";
import { IconButton } from "@/components/ui/icon-button";
import { TableFilterBar } from "@/components/TableFilterBar";
import type { SortOption } from "@/components/TableFilterBar";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { canEditCatalogueRecord, type CatalogueAccess } from "@/lib/catalogue/access";

import { supplierDeletionOutcome, supplierDeletionPrompt, type SupplierDeletionMode } from "./supplier-deletion";

type Supplier = {
  documentCode?: string;
  id: string;
  created_at: string;
  name: string;
  address: string | null;
  city: string | null;
  postal_code: string | null;
  country: string | null;
  email: string | null;
  phone: string | null;
  contact_name: string | null;
  siret: string | null;
  vat_number: string | null;
  payment_terms: string | null;
  is_active: boolean;
  created_by?: string | null;
};

type SuppliersResponse = {
  items: Supplier[];
  access?: { user_id: string; can_add: boolean; can_edit_shared: boolean };
};

const SUPPLIERS_SORT_OPTIONS: SortOption[] = [
  { key: "name", label: "Nom", defaultDirection: "asc" },
  { key: "city", label: "Ville" },
  { key: "created_at", label: "Date d'ajout", defaultDirection: "desc" },
];

type SupplierFormState = {
  name: string;
  address: string;
  city: string;
  postal_code: string;
  country: string;
  email: string;
  phone: string;
  contact_name: string;
  siret: string;
  vat_number: string;
  payment_terms: string;
};

const EMPTY_FORM: SupplierFormState = {
  name: "",
  address: "",
  city: "",
  postal_code: "",
  country: "France",
  email: "",
  phone: "",
  contact_name: "",
  siret: "",
  vat_number: "",
  payment_terms: "",
};



/** TI-689: shown instead of the buttons on a supplier the member may not change. */
const SHARED_BASE_NOTE = "Base commune";

export default function SuppliersPage() {
  const confirm = useConfirm();
  const [formState, setFormState] = useState<SupplierFormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [codeDirty, setCodeDirty] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [pageNotice, setPageNotice] = useState<string | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const nameFieldRef = useRef<HTMLInputElement | null>(null);

  const [displayedSuppliers, setDisplayedSuppliers] = useState<Supplier[]>([]);

  const fetchSuppliers = useCallback(async () => {
    return fetchApi<SuppliersResponse>("/api/suppliers");
  }, []);

  const {
    data: suppliersResponse,
    error: loadError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<SuppliersResponse>("suppliers", fetchSuppliers, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
  });
  const register = useCategoryCodes("supplier");
  const codes = register.data?.codes;
  const suppliers = useMemo(() => (suppliersResponse?.items ?? []).map(item => ({
    ...item, documentCode: codes?.["supplier:" + item.id] ?? "",
  })), [suppliersResponse, codes]);
  // TI-689: the buttons follow the member's rights, cached with the list they belong to; the database decides.
  const access = useMemo<CatalogueAccess | null>(() => {
    const granted = suppliersResponse?.access;
    return granted
      ? { userId: granted.user_id, canAdd: granted.can_add, canEditShared: granted.can_edit_shared }
      : null;
  }, [suppliersResponse]);
  const canAdd = access?.canAdd === true;

  const closeForm = useCallback(() => {
    setIsFormOpen(false);
    setFormError(null);
    setIsSubmitting(false);
    setEditingId(null);
    setFormState(EMPTY_FORM);
  }, []);

  const openCreateForm = useCallback(() => {
    setFormError(null);
    setIsSubmitting(false);
    setEditingId(null);
    setFormState(EMPTY_FORM);
    setIsFormOpen(true);
  }, []);

  const openEditForm = useCallback((supplier: Supplier) => {
    setFormError(null);
    setIsSubmitting(false);
    setEditingId(supplier.id);
    setFormState({
      name: supplier.name ?? "",
      address: supplier.address ?? "",
      city: supplier.city ?? "",
      postal_code: supplier.postal_code ?? "",
      country: supplier.country ?? "France",
      email: supplier.email ?? "",
      phone: supplier.phone ?? "",
      contact_name: supplier.contact_name ?? "",
      siret: supplier.siret ?? "",
      vat_number: supplier.vat_number ?? "",
      payment_terms: supplier.payment_terms ?? "",
    });
    setIsFormOpen(true);
  }, []);

  // « ?fiche=<id> » opens that supplier's sheet once the list is read: a supplier created from a material request
  // is a name alone, and the request leads here to fill the rest. Asked once; who may not change it sees the list.
  const sheetAsked = useRef(false);
  useEffect(() => {
    if (sheetAsked.current || !suppliersResponse) return;
    sheetAsked.current = true;
    const asked = new URLSearchParams(window.location.search).get("fiche");
    const supplier = asked ? suppliers.find((candidate) => candidate.id === asked) : undefined;
    if (supplier && canEditCatalogueRecord(access, supplier.created_by)) openEditForm(supplier);
  }, [access, openEditForm, suppliers, suppliersResponse]);

  function updateField<K extends keyof SupplierFormState>(
    key: K,
    value: SupplierFormState[K]
  ) {
    setFormState((prev) => ({ ...prev, [key]: value }));
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (codeDirty) return;
    setFormError(null);
    setIsSubmitting(true);

    const payload = {
      name: formState.name.trim(),
      address: formState.address.trim() || null,
      city: formState.city.trim() || null,
      postal_code: formState.postal_code.trim() || null,
      country: formState.country.trim() || null,
      email: formState.email.trim() || null,
      phone: formState.phone.trim() || null,
      contact_name: formState.contact_name.trim() || null,
      siret: formState.siret.trim() || null,
      vat_number: formState.vat_number.trim() || null,
      payment_terms: formState.payment_terms.trim() || null,
      is_active: true,
    };

    try {
      await fetchApi("/api/suppliers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          editingId
            ? { action: "update", id: editingId, item: payload }
            : { action: "create", item: payload }
        ),
      });
      await mutate();
      if (register.tenantId) void register.mutate();
      closeForm();
    } catch (error) {
      setFormError(userErrorMessage(error, "Enregistrement impossible."));
      setIsSubmitting(false);
    }
  }

  async function onDelete(supplier: Supplier) {
    setPageError(null);
    setPageNotice(null);
    try {
      const usage = await fetchApi<{ linked_orders_count: number }>(
        `/api/suppliers?view=usage&id=${encodeURIComponent(supplier.id)}`
      );

      const asked = usage.linked_orders_count > 0 ? "archive" : "delete";
      const confirmed = await confirm(supplierDeletionPrompt(supplier.name, usage.linked_orders_count));
      if (!confirmed) return;

      const result = await fetchApi<{ id: string; mode: SupplierDeletionMode }>("/api/suppliers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", id: supplier.id }),
      });
      setPageNotice(supplierDeletionOutcome(supplier.name, result.mode, asked));
      await mutate();
    } catch (error) {
      setPageError(userErrorMessage(error, "Suppression impossible."));
    }
  }

  const emptyTitle = suppliers.length === 0 ? "Aucun fournisseur" : "Aucun résultat";
  const emptyDescription = suppliers.length > 0
    ? undefined
    : canAdd ? undefined : "Un administrateur ou un ingénieur peut en ajouter.";
  const emptyIcon = suppliers.length === 0 ? <BriefcaseIcon /> : <SearchIcon />;

  // A column nobody filled says nothing: read over the whole list, never over a search.
  const shows = {
    contact: registerColumnTells(suppliers.map((supplier) => supplier.contact_name)),
    city: registerColumnTells(suppliers.map((supplier) => supplier.city)),
    email: registerColumnTells(suppliers.map((supplier) => supplier.email)),
    phone: registerColumnTells(suppliers.map((supplier) => supplier.phone)),
  };
  const columnCount = 2 + (codes ? 1 : 0) + Object.values(shows).filter(Boolean).length;

  const supplierName = (supplier: Supplier) => canEditCatalogueRecord(access, supplier.created_by) ? (
    <Button
      type="button"
      variant="link"
      aria-label={`Modifier ${supplier.name}`}
      className="min-h-11! justify-start text-start [font-size:inherit] font-semibold whitespace-normal text-foreground md:min-h-0! md:pointer-coarse:min-h-11!"
      onClick={() => openEditForm(supplier)}
    >
      {supplier.name}
    </Button>
  ) : <span className="font-semibold text-foreground">{supplier.name}</span>;

  const supplierActions = (supplier: Supplier) => {
    if (!canEditCatalogueRecord(access, supplier.created_by)) {
      return access ? <span className="text-xs text-muted-foreground">{SHARED_BASE_NOTE}</span> : null;
    }
    return (
      <RowActionsMenu
        name={supplier.name}
        actions={[
          { label: "Modifier", icon: <PencilIcon />, onSelect: () => openEditForm(supplier) },
          { label: "Supprimer", icon: <TrashIcon />, destructive: true, onSelect: () => void onDelete(supplier) },
        ]}
      />
    );
  };

  const header = (
    <PageHeader
      title="Fournisseurs"
      context={suppliers.length ? plural(suppliers.length, "fournisseur") : undefined}
      actions={
        <>
          {canAdd ? (
            <Button
              leftIcon={<PlusIcon aria-hidden="true" />}
              onClick={openCreateForm}
            >
              Ajouter un fournisseur
            </Button>
          ) : null}
          <IconButton
            variant="outline"
            size="icon"
            label={isValidating ? "Actualisation en cours" : "Actualiser les fournisseurs"}
            disabled={isValidating}
            onClick={() => void mutate()}
            icon={<RotateCwIcon aria-hidden="true" className={isValidating ? "animate-spin motion-reduce:animate-none" : undefined} />}
          />
        </>
      }
    />
  );
  const tabs = <PageTabs label={REFERENTIEL_TABS_LABEL} tabs={REFERENTIEL_TABS} section="referentiel" />;

  return (
    <PageLayout className="animate-fade-in" tabs={tabs} header={header}>
      {pageError ? (
        <Alert variant="danger" className="mb-6">
          {pageError}
        </Alert>
      ) : null}
      {pageNotice ? (
        <Alert variant="success" className="mb-6">
          {pageNotice}
        </Alert>
      ) : null}

      <Dialog
        closeOnOutsidePress={false}
        open={isFormOpen}
        onOpenChange={(open) => {
          if (!open && !isSubmitting) closeForm();
        }}
      >
        <DialogContent size="xl" initialFocus={nameFieldRef} data-supplier-modal-root>
          <DialogHeader>
            <DialogTitle>
              {editingId ? "Modifier le fournisseur" : "Ajouter un fournisseur"}
            </DialogTitle>
            <DialogDescription>Seul le nom est obligatoire.</DialogDescription>
          </DialogHeader>

          <form className="flex min-h-0 flex-col gap-4" onSubmit={onSubmit}>
            <DialogBody className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              <ReferentielFormField
                ref={nameFieldRef}
                id="supplier-name"
                label="Nom *"
                className="sm:col-span-2 lg:col-span-3"
                name="organization"
                autoComplete="organization"
                placeholder="Nom de l’entreprise"
                required
                value={formState.name}
                onChange={(event) => updateField("name", event.target.value)}
              />
              {editingId
                ? <SheetCode onDirtyChange={setCodeDirty} entity={{ kind: "supplier", id: editingId, name: formState.name }} />
                : <CreationCode kind="supplier" name={formState.name} />}
              <ReferentielFormField
                id="supplier-contact"
                label="Contact"
                name="contact-name"
                autoComplete="name"
                placeholder="Nom du contact"
                value={formState.contact_name}
                onChange={(event) => updateField("contact_name", event.target.value)}
              />
              <ReferentielFormField
                id="supplier-phone"
                label="Téléphone"
                name="phone"
                type="tel"
                autoComplete="tel"
                placeholder="01 00 00 00 00"
                value={formState.phone}
                onChange={(event) => updateField("phone", event.target.value)}
              />
              <ReferentielFormField
                id="supplier-email"
                label="E-mail"
                name="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder="contact@fournisseur.fr"
                value={formState.email}
                onChange={(event) => updateField("email", event.target.value)}
              />
              <ReferentielFormField
                id="supplier-address"
                label="Adresse"
                className="sm:col-span-2 lg:col-span-3"
                control={
                  <Textarea
                    id="supplier-address"
                    name="street-address"
                    autoComplete="street-address"
                    className="min-h-20"
                    placeholder="Adresse complète"
                    value={formState.address}
                    onChange={(event) => updateField("address", event.target.value)}
                  />
                }
              />
              <ReferentielFormField
                id="supplier-postal"
                label="Code postal"
                name="postal-code"
                autoComplete="postal-code"
                placeholder="78120"
                value={formState.postal_code}
                onChange={(event) => updateField("postal_code", event.target.value)}
              />
              <ReferentielFormField
                id="supplier-city"
                label="Ville"
                name="city"
                autoComplete="address-level2"
                placeholder="Rambouillet"
                value={formState.city}
                onChange={(event) => updateField("city", event.target.value)}
              />
              <ReferentielFormField
                id="supplier-country"
                label="Pays"
                name="country"
                autoComplete="country-name"
                placeholder="France"
                value={formState.country}
                onChange={(event) => updateField("country", event.target.value)}
              />
              <ReferentielFormField
                id="supplier-siret"
                label="SIRET"
                name="siret"
                autoComplete="off"
                placeholder="123 456 789 00000"
                value={formState.siret}
                onChange={(event) => updateField("siret", event.target.value)}
              />
              <ReferentielFormField
                id="supplier-vat"
                label="TVA intracommunautaire"
                name="vat-number"
                autoComplete="off"
                placeholder="FR12345678901"
                value={formState.vat_number}
                onChange={(event) => updateField("vat_number", event.target.value)}
              />
              <ReferentielFormField
                id="supplier-payment"
                label="Conditions de paiement"
                name="payment-terms"
                autoComplete="off"
                placeholder="À 30 jours fin de mois"
                value={formState.payment_terms}
                onChange={(event) => updateField("payment_terms", event.target.value)}
              />
            </DialogBody>

            {formError ? <Alert variant="danger">{formError}</Alert> : null}

            <DialogFooter>
              <Button variant="outline" size="lg" onClick={closeForm} disabled={isSubmitting}>
                Annuler
              </Button>
              <Button type="submit" size="lg" disabled={codeDirty} loading={isSubmitting}>
                {editingId ? "Mettre à jour" : "Ajouter"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <RegisterCard flush aria-label="Fournisseurs">
        <TableFilterBar
          data={suppliers}
          onDataChange={setDisplayedSuppliers}
          search={{
            placeholder: codes ? "Rechercher par nom, code ou ville…" : "Rechercher par nom ou ville…",
            fields: ["name", "city", "documentCode"],
          }}
          sortOptions={SUPPLIERS_SORT_OPTIONS}
          resultCountLabel="fournisseurs"
          showResultCount={displayedSuppliers.length !== suppliers.length}
        />
        <h2 className="sr-only" id="section-liste-des-fournisseurs">Liste des fournisseurs</h2>
        {loadError ? (
          <div className="p-4">
            <Alert variant="danger">{loadError.message}</Alert>
          </div>
        ) : null}

        <div className="md:hidden" role="region" aria-labelledby="section-liste-des-fournisseurs">
          {isLoading ? (
            <LoadingState label="Chargement des fournisseurs…" />
          ) : displayedSuppliers.length === 0 ? (
            <EmptyState variant="plain" icon={emptyIcon} title={emptyTitle} description={emptyDescription} />
          ) : (
            <ul className="divide-y divide-border-subtle">
              {displayedSuppliers.map((supplier) => (
                <li key={supplier.id} className="flex min-w-0 items-start gap-2 px-6 py-2">
                  <div className="min-w-0 flex-1 py-2 text-sm">
                    <h3 className="break-words">{supplierName(supplier)}</h3>
                    {supplier.documentCode ? <p className="typo-data mt-1">{supplier.documentCode}</p> : null}
                    {supplier.city || supplier.country ? (
                      <p className="mt-1 text-muted-foreground">
                        {[supplier.city, supplier.country].filter(Boolean).join(", ")}
                      </p>
                    ) : null}
                    {supplier.contact_name ? <p className="mt-1 text-foreground-secondary">{supplier.contact_name}</p> : null}
                    {supplier.email ? (
                      <a href={`mailto:${supplier.email}`} className="mt-1 block break-all text-primary hover:underline">
                        {supplier.email}
                      </a>
                    ) : null}
                    {supplier.phone ? (
                      <a href={`tel:${supplier.phone}`} className="mt-1 block break-all text-primary hover:underline">
                        {supplier.phone}
                      </a>
                    ) : null}
                  </div>
                  {supplierActions(supplier)}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="register-table-frame hidden md:block">
          <RegisterTableScroll label="Liste des fournisseurs">
            <table className="register-table" data-register="synthese">
              <thead>
                <tr>
                  <th scope="col">Nom</th>
                  {codes && <th scope="col">Code</th>}
                  {shows.contact && <th scope="col" data-fold-below="60">Contact</th>}
                  {shows.city && <th scope="col">Ville</th>}
                  {shows.email && <th scope="col">E-mail</th>}
                  {shows.phone && <th scope="col" data-fold-below="60">Téléphone</th>}
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr>
                    <td colSpan={columnCount} className="p-0">
                      <LoadingState label="Chargement des fournisseurs…" />
                    </td>
                  </tr>
                ) : displayedSuppliers.length === 0 ? (
                  <EmptyTableRow colSpan={columnCount} icon={emptyIcon} title={emptyTitle} description={emptyDescription} />
                ) : (
                  displayedSuppliers.map((supplier) => (
                    <tr key={supplier.id}>
                      <td className="whitespace-normal">
                        {supplierName(supplier)}
                        {supplier.contact_name || supplier.phone ? (
                          <p data-unfold-below="60" className="pb-2 text-xs text-muted-foreground">
                            {[supplier.contact_name, supplier.phone].filter(Boolean).join(" · ")}
                          </p>
                        ) : null}
                      </td>
                      {codes && <td className="typo-data">{supplier.documentCode || <NotFilled />}</td>}
                      {shows.contact && <td data-fold-below="60">{supplier.contact_name || <NotFilled />}</td>}
                      {shows.city && <td>{supplier.city || <NotFilled />}</td>}
                      {shows.email && (
                        <td>
                          {supplier.email ? (
                            <a href={`mailto:${supplier.email}`} className="text-primary hover:underline">
                              {supplier.email}
                            </a>
                          ) : <NotFilled />}
                        </td>
                      )}
                      {shows.phone && <td data-fold-below="60">{supplier.phone || <NotFilled />}</td>}
                      <td className="text-right">{supplierActions(supplier)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </RegisterTableScroll>
        </div>
      </RegisterCard>
    </PageLayout>
  );
}
