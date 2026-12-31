"use client";

import { useCallback, useEffect, useState } from "react";
import { ChartLineIcon, PencilIcon, PlusIcon, TrashIcon } from "lucide-react";

import { fetchApi } from "@/components/catalogue/api";
import type { MaterialIndex } from "@/components/catalogue/types";
import { EditCellButton } from "@/components/data-table/EditCellButton";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { TableScrollRegion } from "@/components/data-table/TableScrollRegion";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { FilterRow, FilterSearch } from "@/components/TableFilterBar";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NotFilled } from "@/components/ui/not-filled";
import { RegisterCard } from "@/components/ui/register-card";
import { Textarea } from "@/components/ui/textarea";
import { formatDay, formatDecimal } from "@/lib/format/fr";
import { URL_SEARCH_MAX_LENGTH } from "@/lib/http/search-limits";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { pluralCount } from "@/lib/text/plural";

type IndicesListResponse = {
  items: MaterialIndex[];
};

type MaterialIndexFormState = {
  index_code: string;
  label: string;
  index_value: string;
  index_date: string;
  unit: string;
  source: string;
};

/** The stored base of an index is a code; the form shows it in words and gives the code back. */
const BASE_100 = "base_100";
const BASE_100_LABEL = "Base 100";
const toUnitInput = (unit: string | null | undefined) => (!unit || unit === BASE_100 ? BASE_100_LABEL : unit);
const fromUnitInput = (unit: string) => (!unit.trim() || unit.trim().toLowerCase() === BASE_100_LABEL.toLowerCase() ? BASE_100 : unit.trim());

const EMPTY_FORM: MaterialIndexFormState = {
  index_code: "",
  label: "",
  index_value: "",
  index_date: "",
  unit: BASE_100_LABEL,
  source: "",
};

const COLUMN_COUNT = 6;

function indexCode(item: MaterialIndex) {
  return item.index_code || item.code || "-";
}

export function IndicesManager() {
  const confirm = useConfirm();
  const [items, setItems] = useState<MaterialIndex[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isBulkRunning, setIsBulkRunning] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [activeSearch, setActiveSearch] = useState("");
  const [formState, setFormState] = useState<MaterialIndexFormState>(EMPTY_FORM);
  const [bulkPayload, setBulkPayload] = useState(
    JSON.stringify(
      [
        {
          index_code: "CU",
          label: "Cuivre",
          index_value: 100,
          index_date: null,
          unit: "base_100",
          source: null,
          metadata: {},
        },
      ],
      null,
      2
    )
  );
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const query = new URLSearchParams();
      query.set("limit", "400");
      if (activeSearch.trim()) {
        query.set("search", activeSearch.trim());
      }

      const data = await fetchApi<IndicesListResponse>(`/api/indices?${query.toString()}`);
      setItems(data.items ?? []);
    } catch (loadError) {
      setError(userErrorMessage(loadError, "Impossible de charger les indices."));
    } finally {
      setIsLoading(false);
    }
  }, [activeSearch]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    const next = search.trim();
    if (next === activeSearch) return;
    const timeout = window.setTimeout(() => setActiveSearch(next), 300);
    return () => window.clearTimeout(timeout);
  }, [activeSearch, search]);

  function closeForm() {
    setIsFormOpen(false);
    setEditingId(null);
    setFormState(EMPTY_FORM);
    setFormError(null);
  }

  function openCreateForm() {
    setError(null);
    setSuccess(null);
    setIsFormOpen(true);
  }

  function onEdit(item: MaterialIndex) {
    setEditingId(item.id);
    setFormState({
      index_code: item.index_code ?? item.code ?? "",
      label: item.label ?? "",
      index_value:
        typeof item.index_value === "number"
          ? String(item.index_value)
          : typeof item.value === "number"
            ? String(item.value)
            : "",
      index_date: item.index_date ?? item.effective_date ?? "",
      unit: toUnitInput(item.unit),
      source: item.source ?? "",
    });
    setError(null);
    setSuccess(null);
    setIsFormOpen(true);
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const parsedValue = Number(formState.index_value.replace(",", "."));
    if (!Number.isFinite(parsedValue) || parsedValue < 0) {
      setFormError("Valeur d'indice invalide.");
      return;
    }

    if (!formState.index_code.trim() || !formState.label.trim()) {
      setFormError("Le code et le libellé de l'indice sont requis.");
      return;
    }

    setIsSaving(true);
    setFormError(null);
    setSuccess(null);

    const item = {
      index_code: formState.index_code.trim(),
      label: formState.label.trim(),
      index_value: parsedValue,
      index_date: formState.index_date || null,
      unit: fromUnitInput(formState.unit),
      source: formState.source.trim() || null,
    };

    try {
      await fetchApi<{ item: MaterialIndex }>("/api/indices", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          editingId ? { action: "update", id: editingId, item } : { action: "create", item }
        ),
      });

      setSuccess(editingId ? "Indice mis à jour." : "Indice créé.");
      closeForm();
      await loadItems();
    } catch (saveError) {
      setFormError(userErrorMessage(saveError, "Impossible d'enregistrer l'indice.", OUTCOME_UNKNOWN_MESSAGE));
    } finally {
      setIsSaving(false);
    }
  }

  async function onDelete(item: MaterialIndex) {
    const confirmed = await confirm({
      title: `Supprimer l'indice ${indexCode(item)} ?`,
      description: "Cette suppression est définitive.",
      confirmLabel: "Supprimer",
      tone: "danger",
    });
    if (!confirmed) return;

    setError(null);
    setSuccess(null);

    try {
      await fetchApi<{ deleted_id: string }>("/api/indices", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "delete",
          id: item.id,
        }),
      });

      setSuccess("Indice supprimé.");
      await loadItems();
    } catch (deleteError) {
      setError(userErrorMessage(deleteError, "Impossible de supprimer l'indice."));
    }
  }

  async function onBulkUpsert() {
    let parsedPayload: unknown;

    try {
      parsedPayload = JSON.parse(bulkPayload);
    } catch {
      setError("Le JSON de mise à jour en masse est invalide.");
      return;
    }

    setIsBulkRunning(true);
    setError(null);
    setSuccess(null);

    try {
      const result = await fetchApi<{ upserted_count: number; mode: string }>("/api/indices", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "bulk-upsert",
          items: parsedPayload,
        }),
      });

      setSuccess(
        `Mise à jour en masse terminée : ${pluralCount(result.upserted_count, "ligne")}.`
      );
      await loadItems();
    } catch (bulkError) {
      setError(userErrorMessage(bulkError, "Impossible d'exécuter la mise à jour en masse."));
    } finally {
      setIsBulkRunning(false);
    }
  }

  function updateField(key: keyof MaterialIndexFormState, value: string) {
    setFormState((prev) => ({ ...prev, [key]: value }));
  }

  return (
    <div className="space-y-4">
      {error ? <Alert variant="danger">{error}</Alert> : null}
      {success ? <Alert variant="success">{success}</Alert> : null}

      <RegisterCard
        flush
        aria-label="Liste des indices"
        aria-busy={isLoading}
      >
        <FilterRow
          count={isLoading || items.length === 0 ? undefined : pluralCount(items.length, "indice")}
          onClear={search ? () => setSearch("") : undefined}
        >
          <FilterSearch
            maxLength={URL_SEARCH_MAX_LENGTH}
            value={search}
            onChange={setSearch}
            placeholder="Code ou libellé…"
            isPending={isLoading || search.trim() !== activeSearch}
          />
          <Button className="ms-auto" leftIcon={<PlusIcon aria-hidden="true" />} onClick={openCreateForm}>Ajouter un indice</Button>
        </FilterRow>
        <TableScrollRegion label="Liste des indices">
          <table className="data-table">
            <thead className="sticky top-0 z-10">
              <tr>
                <th scope="col">Code</th>
                <th scope="col">Libellé</th>
                <th scope="col" className="text-right">Valeur</th>
                <th scope="col" className="whitespace-nowrap">Date d&apos;effet</th>
                <th scope="col">Source</th>
                <th scope="col" className="w-12 text-right">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {isLoading && items.length === 0 ? (
                <tr>
                  <td colSpan={COLUMN_COUNT} className="p-0">
                    <LoadingState label="Chargement des indices…" className="py-8" />
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <EmptyTableRow
                  colSpan={COLUMN_COUNT}
                  variant="compact"
                  icon={<ChartLineIcon />}
                  title={activeSearch ? "Aucun indice ne correspond à la recherche" : "Aucun indice"}
                />
              ) : (
                items.map((item) => {
                  const value = item.index_value ?? item.value;
                  const date = item.index_date ?? item.effective_date;
                  return (
                    <tr key={item.id}>
                      <td className="whitespace-nowrap">
                        <EditCellButton className="whitespace-nowrap font-semibold" disabled={isSaving} onClick={() => onEdit(item)}>
                          {indexCode(item)}
                        </EditCellButton>
                      </td>
                      <td>{item.label || <NotFilled />}</td>
                      <td className="text-right font-mono tabular-nums">
                        {typeof value === "number" ? formatDecimal(value, 3) : <NotFilled />}
                      </td>
                      <td className="whitespace-nowrap">{date ? formatDay(date) : <NotFilled />}</td>
                      <td>{item.source || <NotFilled />}</td>
                      <td className="text-right">
                        <RowActionsMenu
                          name={`l'indice ${indexCode(item)}`}
                          actions={[
                            { label: "Modifier", icon: <PencilIcon />, onSelect: () => onEdit(item) },
                            { label: "Supprimer", icon: <TrashIcon />, destructive: true, onSelect: () => void onDelete(item) },
                          ]}
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </TableScrollRegion>
      </RegisterCard>

      <Disclosure label="Mise à jour en masse">
        <div className="flex max-w-3xl flex-col gap-2">
          <FieldLabel htmlFor="indices-bulk-payload">Indices au format JSON</FieldLabel>
          <Textarea
            id="indices-bulk-payload"
            className="font-mono text-xs"
            aria-describedby="indices-bulk-hint"
            value={bulkPayload}
            onChange={(event) => setBulkPayload(event.target.value)}
            spellCheck={false}
            rows={12}
          />
          <FieldDescription id="indices-bulk-hint" className="text-xs">
            Les codes existants sont mis à jour, les autres créés.
          </FieldDescription>
          <Button variant="outline" className="self-start" onClick={() => void onBulkUpsert()} loading={isBulkRunning}>
            Mettre à jour les indices
          </Button>
        </div>
      </Disclosure>

      <Dialog closeOnOutsidePress={false} open={isFormOpen} onOpenChange={(open) => { if (!open && !isSaving) closeForm(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? "Modifier un indice" : "Ajouter un indice"}</DialogTitle>
          </DialogHeader>
          <form className="grid gap-4 sm:grid-cols-2" onSubmit={onSubmit}>
            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="index-code">Code de l&apos;indice *</FieldLabel>
              <Input
                id="index-code"
                value={formState.index_code}
                onChange={(event) => updateField("index_code", event.target.value)}
                placeholder="Ex. CU"
                autoComplete="off"
                required
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="index-label">Libellé *</FieldLabel>
              <Input
                id="index-label"
                value={formState.label}
                onChange={(event) => updateField("label", event.target.value)}
                placeholder="Ex. Cuivre"
                required
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="index-value">Valeur *</FieldLabel>
              <Input
                id="index-value"
                inputMode="decimal"
                value={formState.index_value}
                onChange={(event) => updateField("index_value", event.target.value)}
                placeholder="Ex. 112,4"
                required
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="index-date">Date d&apos;effet</FieldLabel>
              <Input
                id="index-date"
                type="date"
                value={formState.index_date}
                onChange={(event) => updateField("index_date", event.target.value)}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="index-unit">Unité</FieldLabel>
              <Input
                id="index-unit"
                value={formState.unit}
                onChange={(event) => updateField("unit", event.target.value)}
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="index-source">Source</FieldLabel>
              <Input
                id="index-source"
                value={formState.source}
                onChange={(event) => updateField("source", event.target.value)}
                placeholder="Ex. INSEE"
              />
            </div>

            {formError ? <Alert variant="danger" className="sm:col-span-2">{formError}</Alert> : null}

            <DialogFooter className="sm:col-span-2">
              <Button variant="outline" onClick={closeForm} disabled={isSaving}>Annuler</Button>
              <Button type="submit" loading={isSaving}>{editingId ? "Mettre à jour" : "Ajouter l'indice"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
