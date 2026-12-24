"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { MapPinIcon, PencilIcon, PlusIcon, RotateCcwIcon, RotateCwIcon, SearchIcon, TrashIcon } from "lucide-react";

import { EMPTY_DELIVERY_SITE_FORM, deliverySiteFormPayload, deliverySiteSaveError, type DeliverySiteFormState } from "@/components/delivery-site-form";
import { fetchApi } from "@/components/catalogue/api";
import { ReferentielFormField } from "@/components/catalogue/ReferentielFormField";
import { QuickFilterChips } from "@/components/data-table/QuickFilterChips";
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
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useUserContext } from "@/lib/auth/user-context";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

import { siteDeletionOutcome, siteDeletionPrompt, type SiteDeletionMode } from "./site-deletion";

type DeliverySite = {
  id: string;
  created_at: string;
  name: string;
  project_code: string | null;
  address: string | null;
  city: string | null;
  postal_code: string | null;
  contact_name: string | null;
  contact_phone: string | null;
  is_active: boolean;
};

const SITES_SORT_OPTIONS: SortOption[] = [
  { key: "name", label: "Nom", defaultDirection: "asc" },
  { key: "city", label: "Ville" },
  { key: "created_at", label: "Date d'ajout", defaultDirection: "desc" },
];

const NO_ACTIVE_COMPANY_MESSAGE = "Aucune entreprise active : les chantiers ne peuvent pas être chargés.";

function writeSite<Mode extends string>(action: "delete" | "archive" | "restore", id: string) {
  return fetchApi<{ id: string; mode: Mode }>("/api/delivery-sites", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, id }),
  });
}

export default function SitesPage() {
  const supabase = useMemo(() => createSupabaseBrowserClient(), []);
  const confirm = useConfirm();
  // The directory of the active company. Row policies show a member of several companies the sites of all of them (#620).
  const { tenantId, profile } = useUserContext();
  // Row policies let only an admin write a site: another member reads the directory.
  const canWrite = Boolean(tenantId) && profile?.tenant_role === "admin";

  const [formState, setFormState] = useState<DeliverySiteFormState>(EMPTY_DELIVERY_SITE_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pageError, setPageError] = useState<string | null>(null);
  const [pageNotice, setPageNotice] = useState<string | null>(null);
  const [archivedAsked, setArchivedAsked] = useState(false);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const nameFieldRef = useRef<HTMLInputElement | null>(null);

  const [displayedSites, setDisplayedSites] = useState<DeliverySite[]>([]);

  const fetchSites = useCallback(async ([, company]: readonly [string, string]) => {
    const { data, error } = await supabase
      .from("delivery_sites")
      .select("*")
      .eq("tenant_id", company)
      .order("name", { ascending: true });

    if (error) {
      throw error;
    }

    return (data ?? []) as DeliverySite[];
  }, [supabase]);

  // One cache entry per company; no read while the company is unknown.
  const {
    data: sites = [],
    error: loadError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<DeliverySite[]>(tenantId ? (["delivery-sites", tenantId] as const) : null, fetchSites, {
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
  });

  const archivedCount = sites.filter((site) => !site.is_active).length;
  // Restoring the last archived site leads back to the active ones.
  const showArchived = archivedAsked && archivedCount > 0;
  const listedSites = useMemo(() => sites.filter((site) => site.is_active !== showArchived), [sites, showArchived]);

  const closeForm = useCallback(() => {
    setIsFormOpen(false);
    setFormError(null);
    setIsSubmitting(false);
    setEditingId(null);
    setFormState(EMPTY_DELIVERY_SITE_FORM);
  }, []);

  const openCreateForm = useCallback(() => {
    setFormError(null);
    setIsSubmitting(false);
    setEditingId(null);
    setFormState(EMPTY_DELIVERY_SITE_FORM);
    setIsFormOpen(true);
  }, []);

  const openEditForm = useCallback((site: DeliverySite) => {
    setFormError(null);
    setIsSubmitting(false);
    setEditingId(site.id);
    setFormState({
      name: site.name ?? "",
      project_code: site.project_code ?? "",
      address: site.address ?? "",
      city: site.city ?? "",
      postal_code: site.postal_code ?? "",
      contact_name: site.contact_name ?? "",
      contact_phone: site.contact_phone ?? "",
    });
    setIsFormOpen(true);
  }, []);

  function updateField<K extends keyof DeliverySiteFormState>(
    key: K,
    value: DeliverySiteFormState[K]
  ) {
    setFormState((prev) => ({ ...prev, [key]: value }));
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setIsSubmitting(true);

    const payload = deliverySiteFormPayload(formState);

    const { data: written, error } = editingId
      ? await supabase
          .from("delivery_sites")
          .update(payload)
          .eq("id", editingId)
          .select("id")
      : await supabase.from("delivery_sites").insert(payload).select("id");

    setIsSubmitting(false);

    if (error) {
      setFormError(deliverySiteSaveError(error, payload.project_code, sites));
      return;
    }
    if (!written?.length) {
      setFormError("Rien n’a été enregistré : ce chantier n’existe plus ou vous ne pouvez pas le modifier.");
      return;
    }

    await mutate();
    closeForm();
  }

  async function onDelete(site: DeliverySite) {
    setPageError(null);
    setPageNotice(null);
    const { count, error: countError } = await supabase
      .from("purchase_orders")
      .select("id", { count: "exact", head: true })
      .eq("delivery_site_id", site.id);

    if (countError) {
      setPageError(userErrorMessage(countError, "Les bons de commande de ce chantier n’ont pas pu être lus. Réessayez."));
      return;
    }

    const linkedOrdersCount = count ?? 0;
    // The request is the one the question asked: the orders may change while it is open.
    const asked = linkedOrdersCount > 0 ? "archive" : "delete";
    if (!(await confirm(siteDeletionPrompt(site.name, linkedOrdersCount)))) return;

    try {
      const { mode } = await writeSite<SiteDeletionMode>(asked, site.id);
      setPageNotice(siteDeletionOutcome(site.name, mode, asked));
      await mutate();
    } catch (error) {
      setPageError(userErrorMessage(error, "Le chantier n’a pas pu être supprimé."));
    }
  }

  async function onRestore(site: DeliverySite) {
    setPageError(null);
    setPageNotice(null);
    try {
      await writeSite("restore", site.id);
      setPageNotice(`Chantier « ${site.name} » restauré.`);
      await mutate();
    } catch (error) {
      setPageError(userErrorMessage(error, "Le chantier n’a pas pu être restauré."));
    }
  }

  // Without an active company nothing is read and nothing could be saved: say so instead of an empty directory.
  const noActiveCompany = !tenantId;
  const emptyTitle = listedSites.length === 0 ? "Aucun chantier" : "Aucun résultat";
  const emptyDescription = listedSites.length === 0 && !canWrite ? "Un administrateur peut en ajouter." : undefined;
  const emptyIcon = listedSites.length === 0 ? <MapPinIcon /> : <SearchIcon />;

  // A column nobody filled says nothing: read over the whole list, never over a search.
  const shows = {
    code: registerColumnTells(listedSites.map((site) => site.project_code)),
    city: registerColumnTells(listedSites.map((site) => site.city)),
    contact: registerColumnTells(listedSites.map((site) => site.contact_name)),
    phone: registerColumnTells(listedSites.map((site) => site.contact_phone)),
  };
  const columnCount = 2 + Object.values(shows).filter(Boolean).length;

  // Only an admin writes a site: another member reads its name.
  const siteName = (site: DeliverySite) => canWrite ? (
    <Button
      type="button"
      variant="link"
      aria-label={`Modifier ${site.name}`}
      className="min-h-11! justify-start text-start [font-size:inherit] font-semibold whitespace-normal text-foreground md:min-h-0! md:pointer-coarse:min-h-11!"
      onClick={() => openEditForm(site)}
    >
      {site.name}
    </Button>
  ) : <span className="font-semibold text-foreground">{site.name}</span>;

  const siteActions = (site: DeliverySite) => canWrite ? (
    <RowActionsMenu
      name={site.name}
      actions={[
        { label: "Modifier", icon: <PencilIcon />, onSelect: () => openEditForm(site) },
        site.is_active
          ? { label: "Supprimer", icon: <TrashIcon />, destructive: true, onSelect: () => void onDelete(site) }
          : { label: "Restaurer", icon: <RotateCcwIcon />, onSelect: () => void onRestore(site) },
      ]}
    />
  ) : null;

  const header = (
    <PageHeader
      title="Chantiers"
      context={listedSites.length ? plural(listedSites.length, showArchived ? "chantier archivé" : "chantier", showArchived ? "chantiers archivés" : undefined) : undefined}
      actions={
        <>
          <IconButton
            variant="outline"
            size="icon"
            label={isValidating ? "Actualisation en cours" : "Actualiser les chantiers"}
            disabled={isValidating || noActiveCompany}
            onClick={() => void mutate()}
            icon={<RotateCwIcon aria-hidden="true" className={isValidating ? "animate-spin motion-reduce:animate-none" : undefined} />}
          />
          {canWrite ? (
            <Button leftIcon={<PlusIcon aria-hidden="true" />} onClick={openCreateForm}>
              Ajouter un chantier
            </Button>
          ) : null}
        </>
      }
    />
  );
  const tabs = <PageTabs label={REFERENTIEL_TABS_LABEL} tabs={REFERENTIEL_TABS} section="referentiel" />;

  if (noActiveCompany) {
    return (
      <PageLayout className="animate-fade-in" tabs={tabs} header={header}>
        <Alert variant="warning">{NO_ACTIVE_COMPANY_MESSAGE}</Alert>
      </PageLayout>
    );
  }

  return (
    <PageLayout className="animate-fade-in" tabs={tabs} header={header}>
      {pageError ? (
        <Alert variant="danger" className="mb-4">
          {pageError}
        </Alert>
      ) : null}
      {pageNotice ? (
        <Alert variant="success" className="mb-4">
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
        <DialogContent size="xl" initialFocus={nameFieldRef}>
          <DialogHeader>
            <DialogTitle>{editingId ? "Modifier le chantier" : "Ajouter un chantier"}</DialogTitle>
          </DialogHeader>

          <form className="flex min-h-0 flex-col gap-4" onSubmit={onSubmit}>
            <DialogBody className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <ReferentielFormField
                ref={nameFieldRef}
                id="site-name"
                label="Nom du chantier *"
                className="sm:col-span-2"
                name="site-name"
                autoComplete="off"
                placeholder="Nom du chantier"
                required
                value={formState.name}
                onChange={(event) => updateField("name", event.target.value)}
              />
              <ReferentielFormField
                id="site-project-code"
                label="Code projet"
                name="project-code"
                autoComplete="off"
                placeholder="RESPINS"
                value={formState.project_code}
                onChange={(event) => updateField("project_code", event.target.value)}
              />
              <ReferentielFormField
                id="site-contact"
                label="Contact sur site"
                name="contact-name"
                autoComplete="name"
                placeholder="Nom du contact"
                value={formState.contact_name}
                onChange={(event) => updateField("contact_name", event.target.value)}
              />
              <ReferentielFormField
                id="site-phone"
                label="Téléphone du contact"
                name="contact-phone"
                type="tel"
                autoComplete="tel"
                placeholder="06 00 00 00 00"
                value={formState.contact_phone}
                onChange={(event) => updateField("contact_phone", event.target.value)}
              />
              <ReferentielFormField
                id="site-address"
                label="Adresse"
                className="sm:col-span-2 lg:col-span-3"
                control={
                  <Textarea
                    id="site-address"
                    name="street-address"
                    autoComplete="street-address"
                    className="min-h-20"
                    placeholder="Adresse du chantier"
                    value={formState.address}
                    onChange={(event) => updateField("address", event.target.value)}
                  />
                }
              />
              <ReferentielFormField
                id="site-postal"
                label="Code postal"
                name="postal-code"
                autoComplete="postal-code"
                placeholder="78120"
                value={formState.postal_code}
                onChange={(event) => updateField("postal_code", event.target.value)}
              />
              <ReferentielFormField
                id="site-city"
                label="Ville"
                name="city"
                autoComplete="address-level2"
                placeholder="Rambouillet"
                value={formState.city}
                onChange={(event) => updateField("city", event.target.value)}
              />
            </DialogBody>

            {formError ? <Alert variant="danger">{formError}</Alert> : null}

            <DialogFooter>
              <Button variant="outline" size="lg" onClick={closeForm} disabled={isSubmitting}>
                Annuler
              </Button>
              <Button type="submit" variant="primary" size="lg" loading={isSubmitting}>
                {editingId ? "Mettre à jour" : "Ajouter"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <RegisterCard flush data-rows="airy" aria-label="Chantiers">
        <TableFilterBar
          data={listedSites}
          onDataChange={setDisplayedSites}
          search={{
            placeholder: "Rechercher par nom, code projet ou ville…",
            fields: ["name", "project_code", "city"],
          }}
          sortOptions={SITES_SORT_OPTIONS}
          resultCountLabel="chantiers"
          showResultCount={displayedSites.length !== listedSites.length}
        />
        <h2 className="sr-only" id="section-liste-des-chantiers">Liste des chantiers</h2>
        {archivedCount > 0 ? (
          <QuickFilterChips
            chips={[{ id: "archived", label: "Archivés", count: archivedCount, active: showArchived }]}
            onToggle={(_id, active) => setArchivedAsked(!active)}
          />
        ) : null}
        {loadError ? (
          <div className="p-4">
            <Alert variant="danger">{userErrorMessage(loadError, "Impossible de charger les chantiers.")}</Alert>
          </div>
        ) : null}

        <div className="md:hidden" role="region" aria-labelledby="section-liste-des-chantiers">
          {isLoading ? (
            <LoadingState label="Chargement des chantiers…" />
          ) : displayedSites.length === 0 ? (
            <EmptyState variant="plain" icon={emptyIcon} title={emptyTitle} description={emptyDescription} />
          ) : (
            <ul className="divide-y divide-border-subtle">
              {displayedSites.map((site) => (
                <li key={site.id} className="flex min-w-0 items-start gap-2 px-6 py-2">
                  <div className="min-w-0 flex-1 py-2 text-sm">
                    <h3 className="break-words">{siteName(site)}</h3>
                    {site.project_code ? <p className="typo-data mt-1">{site.project_code}</p> : null}
                    {site.city ? <p className="mt-1 text-muted-foreground">{site.city}</p> : null}
                    {site.contact_name ? <p className="mt-1 text-foreground-secondary">{site.contact_name}</p> : null}
                    {site.contact_phone ? (
                      <a href={`tel:${site.contact_phone}`} className="mt-1 block break-all text-primary hover:underline">
                        {site.contact_phone}
                      </a>
                    ) : null}
                  </div>
                  {siteActions(site)}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="register-table-frame hidden md:block">
          <RegisterTableScroll label="Liste des chantiers">
            <table className="register-table" data-register="synthese">
              <thead>
                <tr>
                  <th scope="col">Nom</th>
                  {shows.code && <th scope="col">Code projet</th>}
                  {shows.city && <th scope="col">Ville</th>}
                  {shows.contact && <th scope="col" data-fold-below="60">Contact</th>}
                  {shows.phone && <th scope="col">Téléphone</th>}
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr>
                    <td colSpan={columnCount} className="p-0">
                      <LoadingState label="Chargement des chantiers…" />
                    </td>
                  </tr>
                ) : displayedSites.length === 0 ? (
                  <EmptyTableRow colSpan={columnCount} icon={emptyIcon} title={emptyTitle} description={emptyDescription} />
                ) : (
                  displayedSites.map((site) => (
                    <tr key={site.id}>
                      <td className="whitespace-normal">
                        {siteName(site)}
                        {site.contact_name ? (
                          <p data-unfold-below="60" className="pb-2 text-xs text-muted-foreground">{site.contact_name}</p>
                        ) : null}
                      </td>
                      {shows.code && <td className="typo-data">{site.project_code || <NotFilled />}</td>}
                      {shows.city && <td>{site.city || <NotFilled />}</td>}
                      {shows.contact && <td data-fold-below="60">{site.contact_name || <NotFilled />}</td>}
                      {shows.phone && (
                        <td>
                          {site.contact_phone ? (
                            <a href={`tel:${site.contact_phone}`} className="text-primary hover:underline">
                              {site.contact_phone}
                            </a>
                          ) : <NotFilled />}
                        </td>
                      )}
                      <td className="text-right">{siteActions(site)}</td>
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
