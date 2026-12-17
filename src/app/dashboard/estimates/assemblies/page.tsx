"use client";

import { useCallback, useMemo, useState } from "react";
import { PlusIcon, RefreshCwIcon, SearchIcon } from "lucide-react";
import useSWR from "swr";

import { AssemblyLibraryActionsMenu } from "@/components/catalogue/AssemblyLibraryActionsMenu";
import {
  AssemblyEditorDialog,
  type AssemblyEditorInput,
} from "@/components/estimates/AssemblyEditorDialog";
import { AssemblyDimensionVariantsDialog } from "@/components/estimates/AssemblyDimensionVariantsDialog";
import { AssemblyReviewDialog } from "@/components/estimates/AssemblyReviewDialog";
import { NativeSelect } from "@/components/ui/native-select";
import { awaitingReview, reviewLabels, type AssemblyReviewState } from "@/lib/estimates/assembly-review";
import { AssemblyLibraryTable } from "@/components/estimates/AssemblyLibraryTable";
import { LibraryNameDialog } from "@/components/estimates/LibraryNameDialog";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { LoadingState } from "@/components/layout/loading-state";
import reading from "@/components/estimates/estimate-reading.module.css";
import { PageHeader } from "@/components/layout/page-header";
import { PageLayout } from "@/components/layout/page-layout";
import { PageTabs } from "@/components/layout/page-tabs";
import { REFERENTIEL_TABS, REFERENTIEL_TABS_LABEL } from "@/lib/navigation/section-tabs";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  createEstimateAssembly,
  deleteEstimateAssembly,
  duplicateEstimateAssembly,
  fetchEstimateAssemblies,
  fetchEstimateAssemblyOptions,
  fetchEstimateAssembly,
  updateEstimateAssembly,
  type EstimateAssemblyDetail,
  type EstimateAssemblySummary,
} from "@/lib/estimates/assemblies-client";
import type { DimensionVariantsCreation } from "@/lib/estimates/assembly-dimension-variants-contract";

/** What the library says after « Décliner sur d'autres dimensions »: the kits created, then those that were not. */
function describeDimensionVariants(outcome: DimensionVariantsCreation) {
  const rounded = outcome.created.flatMap((kit) =>
    kit.rounded_hours.map((line) => `${kit.name}, ligne ${line.position} « ${line.title} »`)
  );
  const created = outcome.created.length > 0
    ? `${outcome.created.length} ${outcome.created.length > 1 ? "kits créés" : "kit créé"} : ${outcome.created.map((kit) => kit.name).join(", ")}.${
      rounded.length > 0 ? ` Temps MO arrondi au millième d’heure : ${rounded.join(", ")} ; ajustez la quantité ou les heures dans ces kits.` : ""
    }`
    : null;
  const notCreated = outcome.not_created.length > 0
    ? `${outcome.not_created.length > 1 ? "Non créés" : "Non créé"} : ${outcome.not_created
      .map((kit) => `${kit.name} (${kit.reason === "name_taken" ? "nom déjà pris" : kit.message})`).join(", ")}.`
    : null;
  return { created, notCreated };
}

export default function EstimateAssembliesPage() {
  const confirm = useConfirm();
  const [scope, setScope] = useState<AssemblyReviewState | "library">("library");
  const [reviewing, setReviewing] = useState<{ rows: EstimateAssemblySummary[]; series: boolean } | null>(null);
  const [search, setSearch] = useState("");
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
  const [renamingAssembly, setRenamingAssembly] = useState<{ id: string; name: string } | null>(null);
  const [duplicatingAssembly, setDuplicatingAssembly] = useState<{ id: string; name: string } | null>(null);
  const [decliningAssembly, setDecliningAssembly] = useState<{ id: string; name: string } | null>(null);

  const swrKey = useMemo(
    () => ["estimate-assemblies", scope, search.trim().toLowerCase()],
    [search, scope]
  );

  const fetcher = useCallback(async () => {
    return fetchEstimateAssemblies({
      scope,
      search: search.trim() || undefined,
      limit: 100,
      order: "recent",
    });
  }, [search, scope]);

  const {
    data: assemblies = [],
    error: loadError,
    isLoading,
    isValidating,
    mutate: refreshRows,
  } = useSWR<EstimateAssemblySummary[]>(swrKey, fetcher, {
    revalidateOnFocus: true,
  });
  const { data: assemblyOptions, mutate: refreshOptions } = useSWR(
    "estimate-assembly-options",
    fetchEstimateAssemblyOptions,
    { revalidateOnFocus: false }
  );
  const mutate = useCallback(async () => {
    await Promise.all([refreshRows(), refreshOptions()]);
  }, [refreshRows, refreshOptions]);
  const laborRoles = assemblyOptions?.laborRoles ?? [];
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
          setSuccessMessage(awaitingReview(savedAssembly.review) ? "Ouvrage enregistré. Contrôles à reprendre avant utilisation en devis." : "Ouvrage mis à jour.");
        } else {
          savedAssembly = await createEstimateAssembly(input);
          setScope("library");
          setSearch("");
          setSuccessMessage("Brouillon enregistré. Ouvrez Fiabilité pour le contrôler avant utilisation en devis.");
        }
        setRefreshedAssemblies((previous) => ({
          ...previous,
          [savedAssembly.id]: savedAssembly,
        }));
        setIsModalOpen(false);
        setEditingAssembly(null);
        await mutate();
      } catch (error) {
        setActionError(
          error instanceof Error ? error.message : "Impossible d'enregistrer l'ouvrage."
        );
      } finally {
        setIsModalSubmitting(false);
      }
    },
    [editingAssembly, mutate]
  );

  const handleEdit = useCallback(async (assembly: EstimateAssemblySummary) => {
    setActionError(null);
    setSuccessMessage(null);
    setBusyAssemblyId(assembly.id);
    try {
      const detail = await fetchEstimateAssembly(assembly.id);
      setEditingAssembly({ ...detail, review: detail.review ? {
        ...detail.review, parents: assembly.review?.parents ?? [],
      } : undefined });
      setIsModalOpen(true);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : "Impossible de charger l'ouvrage."
      );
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
        setActionError(
          error instanceof Error ? error.message : "Impossible de renommer l'ouvrage."
        );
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
        setScope("library");
        setSearch("");
        setSuccessMessage("Copie enregistrée en brouillon.");
        await mutate();
      } catch (error) {
        setActionError(
          error instanceof Error ? error.message : "Impossible de dupliquer l'ouvrage."
        );
      } finally {
        setBusyAssemblyId(null);
      }
    },
    [duplicatingAssembly, mutate]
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
      setSuccessMessage(created + " Les nouveaux ouvrages sont en brouillon.");
      setActionError(notCreated);
      await mutate();
    },
    [mutate]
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
        setActionError(
          error instanceof Error ? error.message : "Impossible de supprimer l'ouvrage."
        );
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
        description="Créez et réutilisez des groupes de lignes préconfigurés dans vos chiffrages."
        actions={
          <div className="flex items-center gap-2">
            <Button
              variant="primary"
              size="md"
              onClick={openCreateModal}
              leftIcon={<PlusIcon aria-hidden="true" />}
            >
              Nouvel ouvrage
            </Button>
            <AssemblyLibraryActionsMenu search={search} onChanged={async () => { await mutate(); }} />
          </div>
        }
      />
    }>
      <div className={reading.page}>

      <div className="flex flex-col gap-4 empty:hidden">
        {actionError && !isModalOpen ? <Alert variant="danger">{actionError}</Alert> : null}
        {successMessage ? <Alert variant="success">{successMessage}</Alert> : null}
        {loadError ? <Alert variant="danger">{loadError.message}</Alert> : null}
      </div>

      <Card className={reading.libraryFrame}>
        <div className={reading.libraryToolbar}>
          <div className={reading.librarySearch}>
            <FieldLabel htmlFor="assembly-search" className="mb-2">
              Rechercher
            </FieldLabel>
            <div className="relative">
              <SearchIcon
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="assembly-search"
                type="search"
                className="pl-8"
                placeholder="Nom, code ou description"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </div>
          </div>
          <div>
            <FieldLabel htmlFor="assembly-scope" className="mb-2">Statut</FieldLabel>
            <NativeSelect id="assembly-scope" value={scope} onChange={e => setScope(e.target.value as typeof scope)}>
              <option value="library">Tous les statuts</option>
              {Object.entries(reviewLabels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            </NativeSelect>
          </div>
          <Button variant="outline" disabled={!assemblies.some(row => awaitingReview(row.review))}
            onClick={() => setReviewing({ rows: assemblies, series: true })}>Valider par série</Button>
          <Button
            variant="outline"
            size="md"
            onClick={() => void mutate()}
            loading={isValidating}
            leftIcon={<RefreshCwIcon aria-hidden="true" />}
          >
            Actualiser
          </Button>
        </div>

        {assemblies.length === 100 && <p className="p-2 text-xs">100 ouvrages affichés. Affinez la recherche pour retrouver les suivants.</p>}
        {isLoading ? (
          <LoadingState label="Chargement des ouvrages…" />
        ) : (
          <AssemblyLibraryTable
            assemblies={assemblies}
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
      </Card>

      {reviewing && <AssemblyReviewDialog {...reviewing} onClose={() => setReviewing(null)}
        onSaved={(count, validated) => {
          setReviewing(null);
          setActionError(null);
          setSuccessMessage(validated ? (count === 1 ? "Kit validé pour les devis." : count + " kits validés pour les devis.") :
            "Contrôles enregistrés. Le kit reste hors devis.");
          void mutate();
        }} />}

      {isModalOpen ? (
        <AssemblyEditorDialog
          key={editingAssembly?.id ?? "new-assembly"}
          isSubmitting={isModalSubmitting}
          initialValue={editingAssembly}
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
