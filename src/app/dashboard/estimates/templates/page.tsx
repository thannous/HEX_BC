"use client";

import { useCallback, useMemo, useState } from "react";
import { RefreshCwIcon } from "lucide-react";
import useSWR from "swr";

import { LibraryNameDialog } from "@/components/estimates/LibraryNameDialog";
import { TemplateLibraryTable } from "@/components/estimates/TemplateLibraryTable";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { LoadingState } from "@/components/layout/loading-state";
import { PageHeader } from "@/components/layout/page-header";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RegisterCard } from "@/components/ui/register-card";
import { FilterRow, FilterSearch } from "@/components/TableFilterBar";
import {
  deleteEstimateTemplate,
  duplicateEstimateTemplate,
  fetchEstimateTemplates,
  updateEstimateTemplate,
  type EstimateTemplateSummary,
} from "@/lib/estimates/templates-client";
import { plural } from "@/lib/text/plural";
import { URL_SEARCH_MAX_LENGTH } from "@/lib/http/search-limits";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";

export default function EstimateTemplatesPage() {
  const confirm = useConfirm();
  const [search, setSearch] = useState("");
  const [busyTemplateId, setBusyTemplateId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [renamingTemplate, setRenamingTemplate] = useState<{ id: string; name: string } | null>(null);
  const [duplicatingTemplate, setDuplicatingTemplate] = useState<{ id: string; name: string } | null>(null);

  const swrKey = useMemo(
    () => ["estimate-templates", search.trim().toLowerCase()],
    [search]
  );

  const fetcher = useCallback(async () => {
    return fetchEstimateTemplates({
      search: search.trim() || undefined,
      limit: 100,
      order: "recent",
    });
  }, [search]);

  const {
    data: templates = [],
    error: loadError,
    isLoading,
    isValidating,
    mutate,
  } = useSWR<EstimateTemplateSummary[]>(swrKey, fetcher, {
    revalidateOnFocus: true,
  });

  const handleRename = useCallback((template: EstimateTemplateSummary) => {
    setRenamingTemplate({ id: template.id, name: template.name });
  }, []);

  const confirmRename = useCallback(
    async (nextName: string) => {
      if (!renamingTemplate || nextName === renamingTemplate.name) {
        setRenamingTemplate(null);
        return;
      }
      setActionError(null);
      setSuccessMessage(null);
      setBusyTemplateId(renamingTemplate.id);
      setRenamingTemplate(null);
      try {
        await updateEstimateTemplate(renamingTemplate.id, { name: nextName });
        setSuccessMessage("Modèle renommé.");
        await mutate();
      } catch (error) {
        setActionError(userErrorMessage(error, "Impossible de renommer le modèle."));
      } finally {
        setBusyTemplateId(null);
      }
    },
    [renamingTemplate, mutate]
  );

  const handleDuplicate = useCallback((template: EstimateTemplateSummary) => {
    setDuplicatingTemplate({ id: template.id, name: template.name });
  }, []);

  const confirmDuplicate = useCallback(
    async (duplicateName: string) => {
      if (!duplicatingTemplate) return;
      setActionError(null);
      setSuccessMessage(null);
      setBusyTemplateId(duplicatingTemplate.id);
      setDuplicatingTemplate(null);
      try {
        await duplicateEstimateTemplate(duplicatingTemplate.id, { name: duplicateName });
        setSuccessMessage("Modèle dupliqué.");
        await mutate();
      } catch (error) {
        setActionError(userErrorMessage(error, "Impossible de dupliquer le modèle.", OUTCOME_UNKNOWN_MESSAGE));
      } finally {
        setBusyTemplateId(null);
      }
    },
    [duplicatingTemplate, mutate]
  );

  const handleDelete = useCallback(
    async (template: EstimateTemplateSummary) => {
      const confirmed = await confirm({
        title: "Supprimer le modèle ?",
        description: `Le modèle « ${template.name} » sera supprimé définitivement.`,
        confirmLabel: "Supprimer",
        tone: "danger",
      });
      if (!confirmed) return;

      setActionError(null);
      setSuccessMessage(null);
      setBusyTemplateId(template.id);
      try {
        await deleteEstimateTemplate(template.id);
        setSuccessMessage("Modèle supprimé.");
        await mutate();
      } catch (error) {
        setActionError(userErrorMessage(error, "Impossible de supprimer le modèle."));
      } finally {
        setBusyTemplateId(null);
      }
    },
    [confirm, mutate]
  );

  return (
    <div className="grid min-w-0 gap-4">
      <PageHeader title="Modèles de chiffrage" className="mb-0" />

      <div className="flex flex-col gap-4 empty:hidden">
        {actionError ? <Alert variant="danger">{actionError}</Alert> : null}
        {successMessage ? <Alert variant="success">{successMessage}</Alert> : null}
        {loadError ? <Alert variant="danger">{userErrorMessage(loadError, "Les modèles n'ont pas été lus.")}</Alert> : null}
      </div>

      <RegisterCard flush aria-label="Bibliothèque de modèles">
        <FilterRow count={isLoading || loadError || templates.length === 0 ? undefined : plural(templates.length, "modèle")}>
          <FilterSearch value={search} onChange={setSearch} maxLength={URL_SEARCH_MAX_LENGTH} placeholder="Nom ou description" isPending={isValidating} />
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Actualiser les modèles"
            disabled={isValidating}
            onClick={() => void mutate()}
          >
            <RefreshCwIcon aria-hidden="true" className={isValidating ? "animate-spin motion-reduce:animate-none" : ""} />
          </Button>
        </FilterRow>

        {isLoading ? (
          <LoadingState label="Chargement des modèles…" />
        ) : loadError && templates.length === 0 ? null : (
          <TemplateLibraryTable
            templates={templates}
            searched={search.trim().length > 0}
            busyTemplateId={busyTemplateId}
            onRename={handleRename}
            onDuplicate={handleDuplicate}
            onDelete={(template) => void handleDelete(template)}
          />
        )}
      </RegisterCard>

      <LibraryNameDialog
        open={renamingTemplate !== null}
        title="Renommer le modèle"
        label="Nouveau nom"
        defaultValue={renamingTemplate?.name ?? ""}
        confirmLabel="Renommer"
        onConfirm={(value) => void confirmRename(value)}
        onCancel={() => setRenamingTemplate(null)}
      />
      <LibraryNameDialog
        open={duplicatingTemplate !== null}
        title="Dupliquer le modèle"
        label="Nom de la copie"
        defaultValue={duplicatingTemplate ? `${duplicatingTemplate.name} (copie)` : ""}
        confirmLabel="Dupliquer"
        onConfirm={(value) => void confirmDuplicate(value)}
        onCancel={() => setDuplicatingTemplate(null)}
      />
    </div>
  );
}
