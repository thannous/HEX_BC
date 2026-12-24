"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";

import { PackageIcon, PencilIcon, PlusIcon, TrashIcon } from "lucide-react";

import { fetchApi } from "@/components/catalogue/api";
import { formatTimestampDay } from "@/components/catalogue/prices-manager/utils";
import type { CatalogueItem } from "@/components/catalogue/types";
import { EditCellButton } from "@/components/data-table/EditCellButton";
import { RowActionsMenu } from "@/components/data-table/RowActionsMenu";
import { TableScrollRegion } from "@/components/data-table/TableScrollRegion";
import { useConfirm } from "@/components/feedback/confirm-provider";
import { isImportRead, statusLabel } from "@/components/imports/ImportHistoryTable";
import { EmptyTableRow } from "@/components/layout/empty-state";
import { LoadingState } from "@/components/layout/loading-state";
import { FilterRow, FilterSearch } from "@/components/TableFilterBar";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Disclosure } from "@/components/ui/disclosure";
import { FieldLabel } from "@/components/ui/field";
import { Input, controlSizes, controlSurface } from "@/components/ui/input";
import { KeyFigure } from "@/components/ui/key-figure";
import { KeyFigureGrid } from "@/components/ui/key-figure-grid";
import { NativeSelect } from "@/components/ui/native-select";
import { NotFilled } from "@/components/ui/not-filled";
import { RegisterCard } from "@/components/ui/register-card";
import { registerColumnTells } from "@/components/ui/register-columns";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NumberInput, parseLocalizedNumberInput } from "@/components/ui-legacy/NumberInput";
import { formatPercent } from "@/lib/format/fr";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { formatEUR, parseEuroToCents } from "@/lib/money";
import { pluralCount } from "@/lib/text/plural";
import { cn } from "@/lib/utils";

type CatalogueListResponse = {
  items: CatalogueItem[];
};

type ImportListItem = {
  id: string;
  filename: string;
  status: string;
  row_count: number;
  created_at: string;
};

type LinkMappedRowsResponse = {
  import_id: string;
  scanned_rows: number;
  linked_count: number;
  created_catalogue_count: number;
  unmatched_count: number;
  dry_run: boolean;
  links?: Array<{
    mapped_row_id: string;
    product_id: string;
    match_type: string;
  }>;
};

type CatalogueFormState = {
  reference: string;
  designation: string;
  unit_price_euros: string;
  /** In percent, as typed: « 5,5 ». */
  tax_rate: string;
  is_active: boolean;
};

const EMPTY_FORM: CatalogueFormState = {
  reference: "",
  designation: "",
  unit_price_euros: "0,00",
  tax_rate: "20",
  is_active: true,
};

function toEuroInput(unitPriceCents: number | undefined | null) {
  if (typeof unitPriceCents !== "number") return "";
  return (unitPriceCents / 100).toFixed(2).replace(".", ",");
}

/** A stored rate in basis points as it is typed: 550 is « 5,5 ». */
function toTaxInput(basisPoints: number) {
  return String(basisPoints / 100).replace(".", ",");
}

/** A typed rate in basis points; null outside 0 to 100 %. */
function parseTaxRate(value: string) {
  const text = value.replace(/[\s%]/g, "").replace(",", ".");
  const percent = text === "" ? Number.NaN : Number(text);
  return Number.isFinite(percent) && percent >= 0 && percent <= 100 ? Math.round(percent * 100) : null;
}

function importOptionLabel({ filename, row_count: rows, status }: ImportListItem) {
  const label = `${filename} — ${pluralCount(rows, "ligne")}`;
  return !status || isImportRead(status) ? label : `${label} (${statusLabel(status).toLowerCase()})`;
}

// M-17: Tab state for catalogue sections
type CatalogueTab = "catalogue" | "liaison";

/** The rows one reading returns at most. */
const CATALOGUE_LIMIT = 300;

export function CatalogueManager() {
  // M-16: Accept ?import_id= query param
  const searchParams = useSearchParams();
  const importIdFromUrl = searchParams.get("import_id");
  const confirm = useConfirm();

  const [activeTab, setActiveTab] = useState<CatalogueTab>(
    importIdFromUrl ? "liaison" : "catalogue"
  );
  const [items, setItems] = useState<CatalogueItem[]>([]);
  const [availableImports, setAvailableImports] = useState<ImportListItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isLinking, setIsLinking] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [searchTerm, setSearchTerm] = useState("");
  const [formState, setFormState] = useState<CatalogueFormState>(EMPTY_FORM);
  // M-16: Replace UUID input with dropdown
  const [linkImportId, setLinkImportId] = useState(importIdFromUrl ?? "");
  const [linkLimit, setLinkLimit] = useState(1000);
  const [linkCreateMissing, setLinkCreateMissing] = useState(true);
  const [linkUpdatePayload, setLinkUpdatePayload] = useState(true);
  const [linkDryRun, setLinkDryRun] = useState(false);
  const [linkSummary, setLinkSummary] = useState<LinkMappedRowsResponse | null>(null);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const search = searchTerm.trim();
      const query = new URLSearchParams();
      query.set("limit", String(CATALOGUE_LIMIT));
      if (search.length > 0) {
        query.set("search", search);
      }

      const data = await fetchApi<CatalogueListResponse>(`/api/catalogue?${query.toString()}`);
      setItems(data.items ?? []);
    } catch (loadError) {
      setError(userErrorMessage(loadError, "Impossible de charger le catalogue."));
    } finally {
      setIsLoading(false);
    }
  }, [searchTerm]);

  // M-16: Load available imports for dropdown
  const loadImports = useCallback(async () => {
    try {
      const response = await fetch("/api/imports", {
        method: "GET",
        cache: "no-store",
      });
      if (!response.ok) return;

      const payload = await response.json();
      const list = Array.isArray(payload) ? payload : (payload?.data ?? []);
      const normalized: ImportListItem[] = list.map((item: Record<string, unknown>) => ({
        id: String(item.id ?? ""),
        filename: String(item.filename ?? item.file_name ?? item.fileName ?? ""),
        status: String(item.status ?? ""),
        row_count: Number(item.row_count ?? item.rows_count ?? 0),
        created_at: String(item.created_at ?? ""),
      }));
      setAvailableImports(normalized);
    } catch {
      // Non-blocking: imports list is optional
    }
  }, []);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    void loadImports();
  }, [loadImports]);

  useEffect(() => {
    const next = searchInput.trim();
    if (next === searchTerm) return;
    const timeout = window.setTimeout(() => setSearchTerm(next), 300);
    return () => window.clearTimeout(timeout);
  }, [searchInput, searchTerm]);

  const showTax = registerColumnTells(items.map((item) => item.tax_rate_bp));
  const columnCount = showTax ? 6 : 5;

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

  function setField<K extends keyof CatalogueFormState>(key: K, value: CatalogueFormState[K]) {
    setFormState((current) => ({ ...current, [key]: value }));
  }

  function onEdit(item: CatalogueItem) {
    setError(null);
    setSuccess(null);
    setEditingId(item.id);
    setIsFormOpen(true);
    setFormState({
      reference: item.reference ?? item.hex_code ?? "",
      designation: item.designation ?? "",
      unit_price_euros: toEuroInput(item.unit_price_cents),
      tax_rate:
        typeof item.tax_rate_bp === "number" && Number.isFinite(item.tax_rate_bp)
          ? toTaxInput(item.tax_rate_bp)
          : EMPTY_FORM.tax_rate,
      is_active: item.is_active ?? true,
    });
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const unitPriceCents = parseEuroToCents(formState.unit_price_euros);
    if (unitPriceCents === null || unitPriceCents < 0) {
      setFormError("Prix unitaire invalide.");
      return;
    }

    const taxRateBp = parseTaxRate(formState.tax_rate);
    if (taxRateBp === null) {
      setFormError("Indiquez un taux de TVA entre 0 et 100 %.");
      return;
    }

    if (!formState.reference.trim() || !formState.designation.trim()) {
      setFormError("Référence et désignation sont requises.");
      return;
    }

    setIsSaving(true);
    setFormError(null);
    setSuccess(null);

    try {
      if (editingId) {
        await fetchApi<{ item: CatalogueItem }>("/api/catalogue", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "update",
            id: editingId,
            item: {
              reference: formState.reference.trim(),
              designation: formState.designation.trim(),
              unit_price_cents: unitPriceCents,
              tax_rate_bp: taxRateBp,
              is_active: formState.is_active,
            },
          }),
        });

        setSuccess("Article mis à jour.");
      } else {
        await fetchApi<{ item: CatalogueItem }>("/api/catalogue", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            action: "create",
            item: {
              reference: formState.reference.trim(),
              designation: formState.designation.trim(),
              unit_price_cents: unitPriceCents,
              tax_rate_bp: taxRateBp,
              is_active: formState.is_active,
            },
          }),
        });

        setSuccess("Article ajouté.");
      }

      closeForm();
      await loadItems();
    } catch (saveError) {
      setFormError(userErrorMessage(saveError, "Impossible d’enregistrer l’article.", OUTCOME_UNKNOWN_MESSAGE));
    } finally {
      setIsSaving(false);
    }
  }

  async function onDelete(item: CatalogueItem) {
    const confirmed = await confirm({
      title: `Supprimer l’article « ${item.designation} » ?`,
      description: "L’article sera retiré du catalogue. Cette suppression est définitive.",
      confirmLabel: "Supprimer",
      tone: "danger",
    });
    if (!confirmed) return;

    setError(null);
    setSuccess(null);

    try {
      await fetchApi<{ deleted_id: string }>("/api/catalogue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "delete",
          id: item.id,
        }),
      });

      setSuccess("Article supprimé.");
      await loadItems();
    } catch (deleteError) {
      setError(userErrorMessage(deleteError, "Impossible de supprimer l’article."));
    }
  }

  async function onRunLinking() {
    if (!linkImportId.trim()) {
      setError("Sélectionnez un import pour lancer la liaison.");
      return;
    }

    setIsLinking(true);
    setError(null);
    setSuccess(null);
    setLinkSummary(null);

    try {
      const summary = await fetchApi<LinkMappedRowsResponse>("/api/catalogue", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          action: "link-mapped-rows",
          import_id: linkImportId.trim(),
          limit: linkLimit,
          create_missing: linkCreateMissing,
          update_payload: linkUpdatePayload,
          dry_run: linkDryRun,
        }),
      });

      setLinkSummary(summary);
      setSuccess(linkDryRun ? "Simulation de liaison terminée." : "Liaison terminée.");
      await loadItems();
    } catch (linkError) {
      setError(userErrorMessage(linkError, "Impossible de lier les lignes importées."));
    } finally {
      setIsLinking(false);
    }
  }

  const linkRate =
    linkSummary && linkSummary.scanned_rows > 0
      ? Math.round((linkSummary.linked_count / linkSummary.scanned_rows) * 100)
      : null;

  return (
    <div className="space-y-6">
      {error ? <Alert variant="danger">{error}</Alert> : null}
      {success && !linkSummary ? <Alert variant="success">{success}</Alert> : null}

      {/* M-17: Tabs separate the catalogue CRUD from the liaison */}
      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as CatalogueTab)} className="gap-4">
        <div className="flex flex-wrap-reverse items-start justify-between gap-x-4 gap-y-2 border-b border-border-subtle">
          <TabsList variant="line" aria-label="Catalogue et liaison">
            <TabsTrigger value="catalogue">Catalogue articles</TabsTrigger>
            <TabsTrigger value="liaison">Liaison lignes importées</TabsTrigger>
          </TabsList>
          {activeTab === "catalogue" ? (
            <Button className="mb-2" leftIcon={<PlusIcon aria-hidden="true" />} onClick={openCreateForm}>
              Ajouter un article
            </Button>
          ) : null}
        </div>

        <TabsContent value="catalogue">
          <RegisterCard flush aria-label="Catalogue articles" aria-busy={isLoading}>
            <FilterRow
              count={isLoading ? undefined : items.length < CATALOGUE_LIMIT ? pluralCount(items.length, "article")
                : `${CATALOGUE_LIMIT} premiers articles : précisez la recherche`}
              onClear={searchInput ? () => setSearchInput("") : undefined}
            >
              <FilterSearch
                value={searchInput}
                onChange={setSearchInput}
                placeholder="Référence ou désignation…"
                isPending={isLoading || searchInput.trim() !== searchTerm}
              />
            </FilterRow>
            <TableScrollRegion label="Articles du catalogue">
              <table className="data-table">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th scope="col">Référence</th>
                    <th scope="col">Désignation</th>
                    <th scope="col" className="text-right">Prix HT</th>
                    {showTax ? <th scope="col" className="text-right">TVA</th> : null}
                    <th scope="col" className="whitespace-nowrap">Mise à jour</th>
                    <th scope="col" className="w-12 text-right">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {isLoading && items.length === 0 ? (
                    <tr>
                      <td colSpan={columnCount} className="p-0">
                        <LoadingState label="Chargement du catalogue…" className="py-8" />
                      </td>
                    </tr>
                  ) : items.length === 0 ? (
                    <EmptyTableRow
                      colSpan={columnCount}
                      variant="compact"
                      icon={<PackageIcon />}
                      title={searchTerm ? "Aucun article ne correspond à la recherche" : "Aucun article au catalogue"}
                    />
                  ) : (
                    items.map((item) => {
                      const reference = item.reference ?? item.hex_code;
                      return (
                        <tr key={item.id}>
                          <td className="whitespace-nowrap">
                            {reference ? (
                              <EditCellButton className="whitespace-nowrap font-mono text-xs" disabled={isSaving} onClick={() => onEdit(item)}>
                                {reference}
                              </EditCellButton>
                            ) : <NotFilled label="Sans référence" />}
                          </td>
                          <td>{item.designation || <NotFilled />}</td>
                          <td className="whitespace-nowrap text-right font-mono tabular-nums">
                            {item.unit_price_cents || item.reference_price_validation_id
                              ? formatEUR(item.unit_price_cents ?? 0)
                              : <NotFilled label="Prix manquant" />}
                          </td>
                          {showTax ? (
                            <td className="whitespace-nowrap text-right tabular-nums">
                              {typeof item.tax_rate_bp === "number" ? formatPercent(item.tax_rate_bp / 100, 2) : <NotFilled />}
                            </td>
                          ) : null}
                          <td className="whitespace-nowrap text-muted-foreground">
                            {formatTimestampDay(item.updated_at ?? item.created_at) ?? <NotFilled />}
                          </td>
                          <td className="text-right">
                            <RowActionsMenu
                              name={reference ?? item.designation}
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
        </TabsContent>

        <TabsContent value="liaison">
          <RegisterCard title="Associer les articles par référence et désignation">
              {/* M-16: Dropdown instead of UUID input */}
              <div className="flex min-w-0 max-w-3xl flex-col gap-2">
                <FieldLabel htmlFor="catalogue-link-import-id">Import source</FieldLabel>
                <NativeSelect
                  id="catalogue-link-import-id"
                  value={linkImportId}
                  onChange={(event) => setLinkImportId(event.target.value)}
                >
                  <option value="">Sélectionnez un import…</option>
                  {availableImports.map((imp) => (
                    <option key={imp.id} value={imp.id}>
                      {importOptionLabel(imp)}
                    </option>
                  ))}
                </NativeSelect>
              </div>

            {/* M-21: Advanced options */}
            <Disclosure label="Options avancées" className="mt-2">
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="flex min-w-0 flex-col gap-2">
                  {/* M-21: Renamed "Limite scan" */}
                  <FieldLabel htmlFor="catalogue-link-limit">Nombre max de lignes à analyser</FieldLabel>
                  <NumberInput
                    id="catalogue-link-limit"
                    className={cn(controlSurface, controlSizes.md, "w-full")}
                    min={1}
                    max={5000}
                    value={linkLimit}
                    parseValue={(value) => {
                      const parsedValue = parseLocalizedNumberInput(value);
                      return parsedValue !== null && Number.isInteger(parsedValue) ? parsedValue : null;
                    }}
                    emptyValue={1}
                    onValueChange={setLinkLimit}
                  />
                </div>
                <div className="flex flex-col justify-end gap-2">
                  <label className="inline-flex min-h-9 items-center gap-2 text-sm text-foreground-secondary">
                    <input
                      type="checkbox"
                      checked={linkCreateMissing}
                      onChange={(event) => setLinkCreateMissing(event.target.checked)}
                    />
                    Créer les articles manquants
                  </label>
                  <label className="inline-flex min-h-9 items-center gap-2 text-sm text-foreground-secondary">
                    <input
                      type="checkbox"
                      checked={linkUpdatePayload}
                      onChange={(event) => setLinkUpdatePayload(event.target.checked)}
                    />
                    Mettre à jour les lignes importées
                  </label>
                </div>
              </div>
            </Disclosure>

            <div className="mt-2">
              {/* M-21: Renamed "Dry run" */}
              <label className="inline-flex min-h-9 items-center gap-2 text-sm text-foreground-secondary">
                <input
                  type="checkbox"
                  checked={linkDryRun}
                  onChange={(event) => setLinkDryRun(event.target.checked)}
                />
                Simulation (sans modification)
              </label>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <Link
                href={linkImportId ? `/dashboard/mappings?import_id=${encodeURIComponent(linkImportId)}` : "/dashboard/mappings"}
                className={buttonVariants({ variant: "outline" })}
              >
                Retour aux colonnes
              </Link>
              {/* Once the rows are linked, the ink goes to the next step. */}
              <Button
                variant={linkSummary && !linkSummary.dry_run && linkSummary.linked_count > 0 ? "outline" : "primary"}
                onClick={() => void onRunLinking()}
                disabled={!linkImportId}
                loading={isLinking}
              >
                Lancer la liaison
              </Button>
            </div>

            {/* M-18 + M-19: Detailed linking results */}
            {linkSummary ? (
              <div className="mt-6 space-y-4">
                {/* M-19: Completion summary */}
                <Alert variant={linkSummary.unmatched_count === 0 ? "success" : "warning"}>
                  <AlertTitle className="text-foreground">
                    {linkSummary.dry_run ? "Simulation terminée" : "Liaison terminée"}
                  </AlertTitle>
                  <AlertDescription>
                    {linkRate !== null ? `${linkRate} % des lignes liées` : "Aucune ligne analysée"}
                  </AlertDescription>
                </Alert>

                <KeyFigureGrid label="Résultat de la liaison">
                  <KeyFigure label="Analysées" value={linkSummary.scanned_rows.toLocaleString("fr-FR")} />
                  <KeyFigure label="Liées" value={linkSummary.linked_count.toLocaleString("fr-FR")} />
                  <KeyFigure label="Créées au catalogue" value={linkSummary.created_catalogue_count.toLocaleString("fr-FR")} />
                  <KeyFigure
                    label="Sans correspondance"
                    value={linkSummary.unmatched_count.toLocaleString("fr-FR")}
                    tone={linkSummary.unmatched_count > 0 ? "danger" : "default"}
                  />
                </KeyFigureGrid>

                {/* M-19: Next step link */}
                {!linkSummary.dry_run && linkSummary.linked_count > 0 ? (
                  <Link href="/dashboard/imports" className={buttonVariants({ variant: "primary" })}>
                    Retour aux imports
                  </Link>
                ) : null}
              </div>
            ) : null}
          </RegisterCard>
        </TabsContent>
      </Tabs>

      <Dialog closeOnOutsidePress={false} open={isFormOpen} onOpenChange={(open) => { if (!open && !isSaving) closeForm(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingId ? "Modifier un article" : "Ajouter un article"}</DialogTitle>
          </DialogHeader>
          <form className="grid gap-4 sm:grid-cols-2" onSubmit={onSubmit}>
            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="catalogue-reference">Référence *</FieldLabel>
              <Input
                id="catalogue-reference"
                autoComplete="off"
                value={formState.reference}
                onChange={(event) => setField("reference", event.target.value)}
                required
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="catalogue-designation">Désignation *</FieldLabel>
              <Input
                id="catalogue-designation"
                value={formState.designation}
                onChange={(event) => setField("designation", event.target.value)}
                required
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="catalogue-unit-price">Prix unitaire HT (€)</FieldLabel>
              <Input
                id="catalogue-unit-price"
                inputMode="decimal"
                value={formState.unit_price_euros}
                onChange={(event) => setField("unit_price_euros", event.target.value)}
                placeholder="0,00"
              />
            </div>

            <div className="flex min-w-0 flex-col gap-2">
              <FieldLabel htmlFor="catalogue-tax-rate">Taux de TVA (%)</FieldLabel>
              <Input
                id="catalogue-tax-rate"
                inputMode="decimal"
                value={formState.tax_rate}
                onChange={(event) => setField("tax_rate", event.target.value)}
              />
            </div>

            <label className="inline-flex w-fit items-center gap-2 text-sm text-foreground-secondary pointer-coarse:min-h-11 sm:col-span-2">
              <input
                type="checkbox"
                checked={formState.is_active}
                onChange={(event) => setField("is_active", event.target.checked)}
              />
              Article actif
            </label>

            {formError ? <Alert variant="danger" className="sm:col-span-2">{formError}</Alert> : null}

            <DialogFooter className="sm:col-span-2">
              <Button variant="outline" onClick={closeForm} disabled={isSaving}>Annuler</Button>
              <Button type="submit" loading={isSaving}>{editingId ? "Mettre à jour" : "Ajouter l’article"}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
