"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import useSWR from "swr";

import { FilterRow } from "@/components/TableFilterBar";
import { AssemblyLibraryActionsMenu } from "@/components/catalogue/AssemblyLibraryActionsMenu";
import { ListPagination } from "@/components/catalogue/ListPagination";
import {
  AssemblyEditorDialog,
  type AssemblyEditorInput,
} from "@/components/estimates/AssemblyEditorDialog";
import { AssemblyDimensionVariantsDialog } from "@/components/estimates/AssemblyDimensionVariantsDialog";
import { AssemblyReviewDialog } from "@/components/estimates/AssemblyReviewDialog";
import { NativeSelect } from "@/components/ui/native-select";
import {
  AWAITING_REVIEW_PARAM, AWAITING_REVIEW_STATES, AWAITING_REVIEW_VALUE, awaitingReview, pendingAssemblyControls,
} from "@/lib/estimates/assembly-review";
import { ActiveColumnFilters, AssemblyFilters, type ColumnFilters } from "@/components/estimates/AssemblyColumnFilter";
import type { AssemblyLibraryBrowse } from "@/lib/estimates/schemas";
import { AssemblyLibraryTable } from "@/components/estimates/AssemblyLibraryTable";
import { LibraryNameDialog } from "@/components/estimates/LibraryNameDialog";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { LoadingState } from "@/components/layout/loading-state";
import reading from "@/components/estimates/estimate-reading.module.css";
import Link from "next/link";
import { useOptionalUserContext } from "@/lib/auth/user-context";
import { canWriteEstimateWorkflows } from "@/lib/estimates/write-role";
import { buttonVariants } from "@/components/ui/button";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageTabs } from "@/components/layout/page-tabs";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { REFERENTIEL_TABS, REFERENTIEL_TABS_LABEL } from "@/lib/navigation/section-tabs";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { RegisterCard } from "@/components/ui/register-card";
import { plural } from "@/lib/text/plural";
import {
  createEstimateAssembly,
  deleteEstimateAssembly,
  duplicateEstimateAssembly,
  fetchAssemblyLibraryPage,
  fetchEstimateAssemblyOptions,
  fetchEstimateAssembly,
  updateEstimateAssembly,
  type EstimateAssemblyDetail,
  type EstimateAssemblySummary,
} from "@/lib/estimates/assemblies-client";
import type { DimensionVariantsCreation } from "@/lib/estimates/assembly-dimension-variants-contract";

/** The detail read carries no review issues: the editor takes them from the library row. */
function withListReview(detail: EstimateAssemblyDetail, listed: EstimateAssemblySummary["review"]): EstimateAssemblyDetail {
  return { ...detail, review: detail.review ? { ...detail.review, issues: listed?.issues ?? [], parents: listed?.parents ?? [] } : undefined };
}

/** What the library says after « Décliner sur d'autres dimensions »: the kits created, then those that were not. */
function describeDimensionVariants(outcome: DimensionVariantsCreation) {
  const rounded = outcome.created.flatMap((kit) =>
    kit.rounded_hours.map((line) => `${kit.name}, ligne ${line.position} « ${line.title} »`)
  );
  const created = outcome.created.length > 0
    ? `${outcome.created.length} ${outcome.created.length > 1 ? "kits créés" : "kit créé"} : ${outcome.created.map((kit) => kit.name).join(", ")}.${
      rounded.length > 0 ? ` Temps arrondi au millième d'heure : ${rounded.join(", ")}. Ajustez la quantité ou les heures.` : ""
    }`
    : null;
  const notCreated = outcome.not_created.length > 0
    ? `${outcome.not_created.length > 1 ? "Non créés" : "Non créé"} : ${outcome.not_created
      .map((kit) => `${kit.name} (${kit.reason === "name_taken" ? "nom déjà pris" : kit.message})`).join(", ")}.`
    : null;
  return { created, notCreated };
}

export default function EstimateAssembliesPage() {
  const canConsult = canWriteEstimateWorkflows(useOptionalUserContext()?.profile?.tenant_role);
  const confirm = useConfirm();
  const [search, setSearch] = useState("");
  const [mode, setMode] = useState<AssemblyLibraryBrowse["mode"]>("name");
  // The notice of the ouvrages to validate, and its e-mail, open the library on them. The filter then lives in the
  // page like any other: the address forgets it, so that removing it is not undone by a reload.
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const opensOnAwaiting = searchParams.get(AWAITING_REVIEW_PARAM) === AWAITING_REVIEW_VALUE;
  const [filters, setFilters] = useState<ColumnFilters>(() => opensOnAwaiting ? { states: [...AWAITING_REVIEW_STATES] } : {});
  useEffect(() => {
    if (!opensOnAwaiting) return;
    const next = new URLSearchParams(searchParams.toString());
    next.delete(AWAITING_REVIEW_PARAM);
    router.replace(next.size ? `${pathname}?${next}` : pathname, { scroll: false });
  }, [opensOnAwaiting, pathname, router, searchParams]);
  const [offset, setOffset] = useState(0);
  const resetFilters = useCallback(() => {
    setSearch("");
    setFilters({});
    setOffset(0);
  }, []);
  const applyFilters = useCallback((next: ColumnFilters) => {
    setFilters(next);
    setOffset(0);
  }, []);
  const hasFilters = !!Object.keys(filters).length || !!search.trim();
  const [reviewing, setReviewing] = useState<{ rows: EstimateAssemblySummary[]; series: boolean } | null>(null);
  const [busyAssemblyId, setBusyAssemblyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isModalSubmitting, setIsModalSubmitting] = useState(false);
  const [editingAssembly, setEditingAssembly] = useState<EstimateAssemblyDetail | null>(
    null
  );
  const [refreshedAssemblies, setRefreshedAssemblies] = useState<
    Record<string, EstimateAssemblyDetail>
  >({});
  const [catalogueRevision, setCatalogueRevision] = useState(0);
  const [renamingAssembly, setRenamingAssembly] = useState<{ id: string; name: string } | null>(null);
  const [duplicatingAssembly, setDuplicatingAssembly] = useState<{ id: string; name: string } | null>(null);
  const [decliningAssembly, setDecliningAssembly] = useState<{ id: string; name: string } | null>(null);

  const browse = useMemo(() => ({ ...filters, mode, offset }), [filters, mode, offset]);
  const {
    data: page,
    error: loadError,
    isLoading,
    isValidating,
    mutate: refreshRows,
  } = useSWR(["assembly-library", search.trim(), browse],
    () => fetchAssemblyLibraryPage(search, browse), { revalidateOnFocus: true });
  const assemblies = page?.rows ?? [];
  const { data: assemblyOptions, mutate: refreshOptions } = useSWR(
    "estimate-assembly-options",
    fetchEstimateAssemblyOptions,
    { revalidateOnFocus: false }
  );
  const mutate = useCallback(async () => {
    await Promise.all([refreshRows(), refreshOptions()]);
  }, [refreshRows, refreshOptions]);
  // The list revalidates on focus. Its rates belong to the same refresh as
  // the checks, whereas the picker options may still be cached.
  const laborRoles = page?.laborRoles ?? assemblyOptions?.laborRoles ?? [];
  const supplyTypes = assemblyOptions?.supplyTypes ?? [];
  const availableAssemblies = assemblyOptions?.assemblies ?? assemblies;

  const openCreateModal = useCallback(() => {
    setEditingAssembly(null);
    setActionError(null);
    setSuccessMessage(null);
    setIsModalOpen(true);
  }, []);

  const closeModal = useCallback(() => {
    if (isModalSubmitting) return;
    setIsModalOpen(false);
    setEditingAssembly(null);
  }, [isModalSubmitting]);

  const handleSubmitModal = useCallback(
    async (input: AssemblyEditorInput) => {
      setActionError(null);
      setSuccessMessage(null);
      setIsModalSubmitting(true);

      try {
        let savedAssembly: EstimateAssemblyDetail;
        if (editingAssembly) {
          savedAssembly = await updateEstimateAssembly(editingAssembly.id, input);
          const review = savedAssembly.review;
          const remaining = review && awaitingReview(review) && pendingAssemblyControls(review);
          setSuccessMessage(remaining ? `Ouvrage enregistré. À vérifier - ${remaining}`
            : awaitingReview(review) ? "Ouvrage enregistré. À valider avant de servir en devis." : "Ouvrage mis à jour.");
        } else {
          savedAssembly = await createEstimateAssembly(input);
          resetFilters();
          setSuccessMessage("Brouillon enregistré. À contrôler dans Fiabilité avant de servir en devis.");
        }
        setRefreshedAssemblies((previous) => ({
          ...previous,
          [savedAssembly.id]: savedAssembly,
        }));
        setIsModalOpen(false);
        setEditingAssembly(null);
        await mutate();
      } catch (error) {
        setActionError(userErrorMessage(error, "Impossible d'enregistrer l'ouvrage."));
      } finally {
        setIsModalSubmitting(false);
      }
    },
    [editingAssembly, mutate, resetFilters]
  );

  const handleEdit = useCallback(async (assembly: EstimateAssemblySummary) => {
    setActionError(null);
    setSuccessMessage(null);
    setBusyAssemblyId(assembly.id);
    try {
      const detail = await fetchEstimateAssembly(assembly.id);
      setEditingAssembly(withListReview(detail, assembly.review));
      setIsModalOpen(true);
    } catch (error) {
      setActionError(userErrorMessage(error, "Impossible de charger l'ouvrage."));
    } finally {
      setBusyAssemblyId(null);
    }
  }, []);

  const handleRename = useCallback((assembly: EstimateAssemblySummary) => {
    setRenamingAssembly({ id: assembly.id, name: assembly.name });
  }, []);

  const confirmRename = useCallback(
    async (nextName: string) => {
      if (!renamingAssembly || nextName === renamingAssembly.name) {
        setRenamingAssembly(null);
        return;
      }
      setActionError(null);
      setSuccessMessage(null);
      setBusyAssemblyId(renamingAssembly.id);
      setRenamingAssembly(null);
      try {
        const renamedAssembly = await updateEstimateAssembly(renamingAssembly.id, {
          name: nextName,
        });
        setRefreshedAssemblies((previous) => ({
          ...previous,
          [renamedAssembly.id]: renamedAssembly,
        }));
        setSuccessMessage("Ouvrage renommé.");
        await mutate();
      } catch (error) {
        setActionError(userErrorMessage(error, "Impossible de renommer l'ouvrage."));
      } finally {
        setBusyAssemblyId(null);
      }
    },
    [renamingAssembly, mutate]
  );

  const handleDuplicate = useCallback((assembly: EstimateAssemblySummary) => {
    setDuplicatingAssembly({ id: assembly.id, name: assembly.name });
  }, []);

  const confirmDuplicate = useCallback(
    async (duplicateName: string) => {
      if (!duplicatingAssembly) return;
      setActionError(null);
      setSuccessMessage(null);
      setBusyAssemblyId(duplicatingAssembly.id);
      setDuplicatingAssembly(null);
      try {
        await duplicateEstimateAssembly(duplicatingAssembly.id, { name: duplicateName });
        resetFilters();
        setSuccessMessage("Copie enregistrée en brouillon.");
        await mutate();
      } catch (error) {
        setActionError(userErrorMessage(error, "Impossible de dupliquer l'ouvrage.", OUTCOME_UNKNOWN_MESSAGE));
      } finally {
        setBusyAssemblyId(null);
      }
    },
    [duplicatingAssembly, mutate, resetFilters]
  );

  const handleDecline = useCallback((assembly: EstimateAssemblySummary) => {
    setActionError(null);
    setSuccessMessage(null);
    setDecliningAssembly({ id: assembly.id, name: assembly.name });
  }, []);

  const handleDimensionVariantsCreated = useCallback(
    async (outcome: DimensionVariantsCreation) => {
      setDecliningAssembly(null);
      const { created, notCreated } = describeDimensionVariants(outcome);
      if (outcome.created.length) resetFilters();
      setSuccessMessage(created + " Les nouveaux ouvrages sont en brouillon.");
      setActionError(notCreated);
      await mutate();
    },
    [mutate, resetFilters]
  );

  const handleDelete = useCallback(
    async (assembly: EstimateAssemblySummary) => {
      const confirmed = await confirm({
        title: "Supprimer l'ouvrage ?",
        description: `L'ouvrage « ${assembly.name} » sera supprimé définitivement.`,
        confirmLabel: "Supprimer",
        tone: "danger",
      });
      if (!confirmed) return;

      setActionError(null);
      setSuccessMessage(null);
      setBusyAssemblyId(assembly.id);
      try {
        await deleteEstimateAssembly(assembly.id);
        setSuccessMessage("Ouvrage supprimé.");
        await mutate();
      } catch (error) {
        setActionError(userErrorMessage(error, "Impossible de supprimer l'ouvrage."));
      } finally {
        setBusyAssemblyId(null);
      }
    },
    [confirm, mutate]
  );

  return (
    <PageLayout tabs={<PageTabs label={REFERENTIEL_TABS_LABEL} tabs={REFERENTIEL_TABS} section="referentiel" />} header={
      <PageHeader
        title="Bibliothèque d'ouvrages"
        actions={
          <>
            {canConsult && <Link className={buttonVariants({ variant: "outline" })} href="/dashboard/products/consultations?source=ouvrages">
              Consulter les fournisseurs
            </Link>}
            <AssemblyLibraryActionsMenu search={search} filtered={!!Object.keys(filters).length} onChanged={async () => { await mutate(); }} />
            <Button
              variant="primary"
              size="md"
              disabled={busyAssemblyId !== null}
              onClick={openCreateModal}
              leftIcon={<PlusIcon aria-hidden="true" />}
            >
              Nouvel ouvrage
            </Button>
          </>
        }
      />
    }>
      <div className={reading.page}>

      <div className="flex flex-col gap-4 empty:hidden">
        {actionError && !isModalOpen ? <Alert variant="danger">{actionError}</Alert> : null}
        {successMessage ? <Alert variant="success">{successMessage}</Alert> : null}
        {loadError ? <Alert variant="danger">{loadError.message}</Alert> : null}
      </div>

      <RegisterCard flush>
        <FilterRow
          label="Filtres des ouvrages"
          onClear={hasFilters ? resetFilters : undefined}
          count={page && (!assemblies.length ? "Aucun résultat" : offset || page.hasMore
            ? (offset + 1) + " - " + (offset + assemblies.length)
            : plural(assemblies.length, "ouvrage"))}
        >
          <NativeSelect size="sm" aria-label="Rechercher dans" value={mode} onChange={event => {
            setMode(event.target.value as typeof mode);
            setOffset(0);
          }}>
            <option value="name">Nom</option>
            <option value="code">Nom et code</option>
            <option value="all">Partout</option>
          </NativeSelect>
          <Input
            type="search"
            size="sm"
            aria-label="Rechercher"
            placeholder={mode === "name" ? "Nom de l'ouvrage" : mode === "code" ? "Nom ou code" : "Nom, code, description ou composant"}
            maxLength={200}
            value={search}
            onChange={(event) => { setSearch(event.target.value); setOffset(0); }}
          />
          <Button variant="outline" disabled={!assemblies.some(row => awaitingReview(row.review))}
            onClick={() => setReviewing({ rows: assemblies, series: true })}>Valider par série</Button>
          <IconButton label="Actualiser" variant="outline" size="icon" icon={<RefreshCwIcon aria-hidden="true" />}
            loading={isValidating} onClick={() => void mutate()} />
          <AssemblyFilters filters={filters} onFilter={applyFilters} />
          <ActiveColumnFilters filters={filters} onFilter={applyFilters} />
        </FilterRow>
        {isLoading ? (
          <LoadingState label="Chargement des ouvrages…" />
        ) : (
          <AssemblyLibraryTable
            key={catalogueRevision}
            canConsult={canConsult}
            assemblies={assemblies}
            filters={filters}
            hasQuery={hasFilters || offset > 0}
            onFilter={applyFilters}
            supplyTypes={supplyTypes}
            laborRoles={laborRoles}
            refreshedAssemblies={refreshedAssemblies}
            busyAssemblyId={busyAssemblyId}
            onReview={row => setReviewing({ rows: [row], series: false })}
            onEdit={handleEdit}
            onRename={handleRename}
            onDuplicate={handleDuplicate}
            onDecline={handleDecline}
            onDelete={(assembly) => void handleDelete(assembly)}
            loadAssembly={fetchEstimateAssembly}
          />
        )}
        <ListPagination
          label="Pagination des ouvrages"
          pending={isLoading}
          hasPrevious={offset > 0}
          hasNext={!!page?.hasMore}
          onPrevious={() => setOffset(n => Math.max(0, n - 100))}
          onNext={() => setOffset(n => n + 100)}
        />
      </RegisterCard>

      {reviewing && <AssemblyReviewDialog {...reviewing} laborRoles={laborRoles} onClose={() => setReviewing(null)}
        onSaved={(count, validated) => {
          setReviewing(null);
          setActionError(null);
          setSuccessMessage(validated ? (count === 1 ? "Kit validé pour les devis." : count + " kits validés pour les devis.") :
            "Contrôles enregistrés. Le kit reste hors devis.");
          void mutate();
        }} />}

      {isModalOpen ? (
        <AssemblyEditorDialog
          key={editingAssembly ? editingAssembly.id + editingAssembly.updatedAt : "new-assembly"}
          isSubmitting={isModalSubmitting}
          initialValue={editingAssembly}
          onProductSaved={() => {
            setRefreshedAssemblies({});
            setCatalogueRevision(revision => revision + 1);
            void mutate().catch(() => setActionError("Article enregistré. Actualisez la bibliothèque pour le voir."));
          }}
          onReviewSaved={async () => {
            if (!editingAssembly) return;
            try {
              const [detail, freshPage] = await Promise.all([fetchEstimateAssembly(editingAssembly.id), refreshRows()]);
              const review = freshPage?.rows.find(row => row.id === detail.id)?.review ?? editingAssembly.review;
              setEditingAssembly(withListReview(detail, review));
              setRefreshedAssemblies(previous => ({ ...previous, [detail.id]: detail }));
              setActionError(null);
            } catch {
              closeModal();
              setActionError("Contrôle enregistré. Rouvrez l'ouvrage pour le voir.");
            }
            void refreshOptions();
          }}
          laborRoles={laborRoles}
          supplyTypes={supplyTypes}
          availableAssemblies={availableAssemblies}
          onClose={closeModal}
          error={actionError}
          onSubmit={handleSubmitModal}
        />
      ) : null}

      {decliningAssembly ? (
        <AssemblyDimensionVariantsDialog
          key={decliningAssembly.id}
          assembly={decliningAssembly}
          supplyTypes={supplyTypes}
          laborRoles={laborRoles}
          onClose={() => setDecliningAssembly(null)}
          onCreated={(outcome) => void handleDimensionVariantsCreated(outcome)}
        />
      ) : null}

      <LibraryNameDialog
        open={renamingAssembly !== null}
        title="Renommer l'ouvrage"
        label="Nouveau nom"
        defaultValue={renamingAssembly?.name ?? ""}
        confirmLabel="Renommer"
        onConfirm={(value) => void confirmRename(value)}
        onCancel={() => setRenamingAssembly(null)}
      />
      <LibraryNameDialog
        open={duplicatingAssembly !== null}
        title="Dupliquer l'ouvrage"
        label="Nom de la copie"
        defaultValue={duplicatingAssembly ? `${duplicatingAssembly.name} (copie)` : ""}
        confirmLabel="Dupliquer"
        onConfirm={(value) => void confirmDuplicate(value)}
        onCancel={() => setDuplicatingAssembly(null)}
      />
      </div>
    </PageLayout>
  );
}
