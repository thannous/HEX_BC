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
import { REFERENTIEL_TABS, REFERENTIEL_TABS_LABEL } from "@/lib/navigation/section-tabs";
import { Card } from "@/components/ui/card";
import { IconButton } from "@/components/ui/icon-button";
import { TableFilterBar } from "@/components/TableFilterBar";
import type { SortOption } from "@/components/TableFilterBar";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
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

const TABLE_COLUMNS = 6;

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
      setPageError("Impossible de vérifier les bons de commande du chantier. Réessayez.");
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
      setPageError(error instanceof Error ? error.message : "Suppression impossible.");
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
      setPageError(error instanceof Error ? error.message : "Restauration impossible.");
    }
  }

  // Without an active company nothing is read and nothing could be saved: say so instead of an empty directory.
  const noActiveCompany = !tenantId;
  const emptyTitle = listedSites.length === 0 ? "Aucun chantier" : "Aucun résultat";
  const emptyDescription = listedSites.length > 0
    ? "Modifiez vos filtres pour voir plus de résultats."
    : canWrite ? undefined : "Un administrateur peut en ajouter.";
  const emptyIcon = listedSites.length === 0 ? <MapPinIcon /> : <SearchIcon />;

  const header = (
    <PageHeader
      title="Chantiers"
      actions={
        <>
          {canWrite ? (
            <Button
              variant="accent"
              size="lg"
              className="min-h-11 flex-1 sm:flex-none"
              leftIcon={<PlusIcon aria-hidden="true" />}
              onClick={openCreateForm}
            >
              Ajouter un chantier
            </Button>
          ) : null}
          <IconButton
            variant="outline"
            size="icon-lg"
            className="size-11"
            label={isValidating ? "Actualisation en cours" : "Actualiser les chantiers"}
            disabled={isValidating || noActiveCompany}
            onClick={() => void mutate()}
            icon={<RotateCwIcon aria-hidden="true" className={isValidating ? "animate-spin motion-reduce:animate-none" : undefined} />}
          />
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
        <DialogContent size="xl" initialFocus={nameFieldRef}>
          <DialogHeader>
            <DialogTitle>{editingId ? "Modifier le chantier" : "Ajouter un chantier"}</DialogTitle>
            <DialogDescription>Seul le nom est obligatoire.</DialogDescription>
          </DialogHeader>

          <form className="flex min-h-0 flex-col gap-4" onSubmit={onSubmit}>
            <DialogBody className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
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
              <Button type="submit" variant="accent" size="lg" loading={isSubmitting}>
                {editingId ? "Mettre à jour" : "Ajouter"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <TableFilterBar
        data={listedSites}
        onDataChange={setDisplayedSites}
        search={{
          placeholder: "Rechercher par nom, code projet ou ville…",
          fields: ["name", "project_code", "city"],
        }}
        sortOptions={SITES_SORT_OPTIONS}
        resultCountLabel="chantiers"
        showResultCount
      />

      <Card className="overflow-hidden">
        <h2 className="sr-only" id="section-liste-des-chantiers">Liste des chantiers</h2>
        {archivedCount > 0 ? (
          <QuickFilterChips
            chips={[{ id: "archived", label: "Archivés", count: archivedCount, active: showArchived }]}
            onToggle={(_id, active) => setArchivedAsked(!active)}
          />
        ) : null}
        {loadError ? (
          <div className="p-4">
            <Alert variant="danger">{loadError.message}</Alert>
          </div>
        ) : null}

        <div className="xl:hidden" role="region" aria-labelledby="section-liste-des-chantiers">
          {isLoading ? (
            <LoadingState label="Chargement des chantiers…" />
          ) : displayedSites.length === 0 ? (
            <EmptyState
              variant="plain"
              icon={emptyIcon}
              title={emptyTitle}
              description={emptyDescription}
            />
          ) : (
            <ul className="grid gap-4 p-4 sm:p-4 lg:grid-cols-2">
              {displayedSites.map((site) => (
                <li key={site.id} className="min-w-0 rounded-control border border-border bg-surface p-4">
                  <div className="flex min-w-0 items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h3 className="break-words font-semibold text-foreground">{site.name}</h3>
                      {site.is_active ? null : <Badge size="sm" className="mt-1">Archivé</Badge>}
                      {site.city ? <p className="mt-1 text-sm text-muted-foreground">{site.city}</p> : null}
                    </div>
                    {site.project_code ? (
                      <Badge variant="accent" className="max-w-[45%]">
                        <span className="truncate">{site.project_code}</span>
                      </Badge>
                    ) : null}
                  </div>

                  <div className="mt-4 space-y-2 text-sm empty:hidden">
                    {site.contact_name ? (
                      <p className="text-foreground-secondary">
                        <span className="font-medium text-foreground">Contact :</span>{" "}
                        {site.contact_name}
                      </p>
                    ) : null}
                    {site.contact_phone ? (
                      <a
                        href={`tel:${site.contact_phone}`}
                        className="block break-all text-primary hover:underline"
                      >
                        {site.contact_phone}
                      </a>
                    ) : null}
                  </div>

                  {canWrite ? (
                    <div className="mt-4 grid grid-cols-2 gap-2 border-t border-border-subtle pt-4">
                      <Button
                        variant="outline"
                        size="md"
                        aria-label={`Modifier ${site.name}`}
                        onClick={() => openEditForm(site)}
                      >
                        Modifier
                      </Button>
                      {site.is_active ? (
                        <Button
                          variant="danger"
                          size="md"
                          aria-label={`Supprimer ${site.name}`}
                          onClick={() => void onDelete(site)}
                        >
                          Supprimer
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="md"
                          aria-label={`Restaurer ${site.name}`}
                          onClick={() => void onRestore(site)}
                        >
                          Restaurer
                        </Button>
                      )}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div
          className="relative hidden overflow-x-auto xl:block"
          role="region"
          aria-label="Liste des chantiers"
          tabIndex={0}
        >
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Nom</th>
                <th scope="col">Code projet</th>
                <th scope="col">Ville</th>
                <th scope="col">Contact</th>
                <th scope="col">Téléphone</th>
                <th scope="col" className="text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {isLoading ? (
                <tr>
                  <td colSpan={TABLE_COLUMNS} className="p-0">
                    <LoadingState label="Chargement des chantiers…" />
                  </td>
                </tr>
              ) : displayedSites.length === 0 ? (
                <EmptyTableRow
                  colSpan={TABLE_COLUMNS}
                  icon={emptyIcon}
                  title={emptyTitle}
                  description={emptyDescription}
                />
              ) : (
                displayedSites.map((site) => (
                  <tr key={site.id}>
                    <td className="font-semibold text-foreground">
                      {site.name}
                      {site.is_active ? null : <Badge size="sm" className="ml-2">Archivé</Badge>}
                    </td>
                    <td>
                      {site.project_code ? (
                        <Badge variant="accent">{site.project_code}</Badge>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td>{site.city ?? "-"}</td>
                    <td>{site.contact_name ?? "-"}</td>
                    <td>
                      {site.contact_phone ? (
                        <a href={`tel:${site.contact_phone}`} className="text-primary hover:underline">
                          {site.contact_phone}
                        </a>
                      ) : (
                        "-"
                      )}
                    </td>
                    <td className="text-right">
                      {canWrite ? (
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`Modifier ${site.name}`}
                            leftIcon={<PencilIcon aria-hidden="true" />}
                            onClick={() => openEditForm(site)}
                          >
                            Modifier
                          </Button>
                          {site.is_active ? (
                            <Button
                              variant="danger"
                              size="sm"
                              aria-label={`Supprimer ${site.name}`}
                              leftIcon={<TrashIcon aria-hidden="true" />}
                              onClick={() => void onDelete(site)}
                            >
                              Supprimer
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              aria-label={`Restaurer ${site.name}`}
                              leftIcon={<RotateCcwIcon aria-hidden="true" />}
                              onClick={() => void onRestore(site)}
                            >
                              Restaurer
                            </Button>
                          )}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </PageLayout>
  );
}
