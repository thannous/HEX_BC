"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import useSWR from "swr";

import { LoadingState } from "@/components/layout/loading-state";
import { Alert } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetClose,
  SheetContent,

  SheetTitle,
} from "@/components/ui/sheet";
import {
  fetchEstimateAssemblies,
  fetchEstimateAssembly,
  type EstimateAssemblyDetail,
  type EstimateAssemblySummary,
} from "@/lib/estimates/assemblies-client";
import { AssemblyCostGapNotice } from "@/components/estimates/AssemblyCostGapNotice";
import { assemblyCostGap } from "@/lib/estimates/assembly-metrics";
import { formatAssemblyTargetPrice } from "@/lib/estimates/assembly-target-price";
import {
  needsKitPriceReview,
  type KitPriceChoice,
  type KitPriceOptions,
} from "@/lib/estimates/kit-price-sources";
import { URL_SEARCH_MAX_LENGTH } from "@/lib/http/search-limits";
import { OUTCOME_UNKNOWN_MESSAGE, userErrorMessage } from "@/lib/http/user-error-message";
import { formatEUR } from "@/lib/money";
import { displayUnit } from "@/lib/units/display";
import { KitPriceSourcesForm } from "@/components/estimates/KitPriceSourcesForm";

type AssemblyPickerProps = {
  isOpen: boolean;
  isReadOnly: boolean;
  anchorItemId: string | null;
  anchorLabel?: string | null;
  onClose: () => void;
  /**
   * Inserts one kit with the tariffs its article lines take; resolves false when the editor refused or could not
   * confirm it (it reports why). Several kits are inserted one after the other, in the order chosen.
   */
  onInsert: (assemblyId: string, priceChoices: KitPriceChoice[]) => Promise<boolean | void>;
  /** Kits lot B: the article lines of the chosen kits, their reference price and their valid tariffs. */
  loadPriceOptions?: (assemblyIds: string[]) => Promise<KitPriceOptions>;
};

function normalizedText(value: string | null | undefined) {
  return (value ?? "").trim().toLowerCase();
}

function formatCurrency(cents: number | null | undefined) {
  return formatEUR(cents ?? 0);
}

function formatHours(value: number | null | undefined) {
  return new Intl.NumberFormat("fr-FR", {
    maximumFractionDigits: 2,
  }).format(value ?? 0);
}

export function AssemblyPicker({
  isOpen,
  isReadOnly,
  anchorItemId,
  anchorLabel,
  onClose,
  onInsert,
  loadPriceOptions,
}: AssemblyPickerProps) {
  const [searchInput, setSearchInput] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  // Kits lot B: several kits may be inserted at once, with one choice of prices. The preview shows the last one chosen.
  const [selectedAssemblyIds, setSelectedAssemblyIds] = useState<string[]>([]);
  const [selectedAssemblyId, setSelectedAssemblyId] = useState<string | null>(null);
  const [priceOptions, setPriceOptions] = useState<KitPriceOptions | null>(null);
  const [isLoadingPrices, setIsLoadingPrices] = useState(false);
  const [priceOptionsFailed, setPriceOptionsFailed] = useState(false);
  const [detailById, setDetailById] = useState<Record<string, EstimateAssemblyDetail>>({});
  const [isInserting, setIsInserting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const priceRequest = useRef<symbol | null>(null);

  const swrKey = useMemo(() => ["assembly-picker", isOpen], [isOpen]);
  const {
    data: assemblies = [],
    isLoading,
    error: loadError,
  } = useSWR<EstimateAssemblySummary[]>(
    swrKey,
    async () => {
      if (!isOpen) return [];
      return fetchEstimateAssemblies({
        limit: 100,
        order: "recent",
      });
    },
    {
      revalidateOnFocus: false,
    }
  );
  // The server searches the whole library by name, description and code: the recent list above holds 100 ouvrages
  // only, and a library imported from a costing workbook holds several hundred.
  const {
    data: searchResults = [],
    isLoading: isSearching,
    error: searchError,
  } = useSWR<EstimateAssemblySummary[]>(
    isOpen && debouncedSearch ? ["assembly-picker-search", debouncedSearch] : null,
    () => fetchEstimateAssemblies({ search: debouncedSearch, limit: 100, order: "recent" }),
    // No previous data: the results of an earlier text must never stay clickable under the new one.
    { revalidateOnFocus: false }
  );
  // Every ouvrage seen since the picker opened, so that one chosen under an earlier search keeps its name and preview.
  const [seenById, setSeenById] = useState<Record<string, EstimateAssemblySummary>>({});
  useEffect(() => {
    if (searchResults.length === 0) return;
    setSeenById((previous) => {
      const next = { ...previous };
      searchResults.forEach((assembly) => { next[assembly.id] = assembly; });
      return next;
    });
  }, [searchResults]);

  useEffect(() => {
    if (!isOpen) return;
    setSearchInput("");
    setDebouncedSearch("");
    setSelectedAssemblyId(null);
    setSelectedAssemblyIds([]);
    setSeenById({});
    setPriceOptions(null);
    setIsLoadingPrices(false);
    setPriceOptionsFailed(false);
    setActionError(null);
  }, [isOpen]);

  useLayoutEffect(() => () => { priceRequest.current = null; }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const timeoutId = window.setTimeout(() => {
      setDebouncedSearch(searchInput.trim().toLowerCase());
    }, 300);
    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [isOpen, searchInput]);

  useEffect(() => {
    if (!isOpen || !debouncedSearch) return;

    const foundIds = new Set(searchResults.map((assembly) => assembly.id));
    const candidates = assemblies.filter((assembly) => {
      if (foundIds.has(assembly.id)) return false;
      const name = normalizedText(assembly.name);
      const description = normalizedText(assembly.description);
      if (name.includes(debouncedSearch) || description.includes(debouncedSearch)) {
        return false;
      }
      return !detailById[assembly.id];
    });

    if (candidates.length === 0) return;

    let active = true;
    void Promise.all(
      candidates.map(async (assembly) => {
        try {
          const detail = await fetchEstimateAssembly(assembly.id);
          return [assembly.id, detail] as const;
        } catch {
          return null;
        }
      })
    ).then((entries) => {
      if (!active) return;
      setDetailById((previous) => {
        const next = { ...previous };
        entries.forEach((entry) => {
          if (!entry) return;
          const [assemblyId, detail] = entry;
          next[assemblyId] = detail;
        });
        return next;
      });
    });

    return () => {
      active = false;
    };
  }, [assemblies, debouncedSearch, detailById, isOpen, searchResults]);

  const filteredAssemblies = useMemo(() => {
    if (!debouncedSearch) return assemblies;

    // The server's matches first, then the recent ouvrages whose component matches (a component title is searched
    // in the recent list only).
    const foundIds = new Set(searchResults.map((assembly) => assembly.id));
    const byComponent = assemblies.filter((assembly) => {
      if (foundIds.has(assembly.id)) return false;
      const name = normalizedText(assembly.name);
      const description = normalizedText(assembly.description);
      if (name.includes(debouncedSearch) || description.includes(debouncedSearch)) {
        return true;
      }

      const detail = detailById[assembly.id];
      if (!detail) return false;
      return detail.items.some((item) =>
        normalizedText(item.title).includes(debouncedSearch)
      );
    });
    return [...searchResults, ...byComponent];
  }, [assemblies, debouncedSearch, detailById, searchResults]);
  const knownAssemblies = useMemo(() => {
    const byId = new Map(Object.entries(seenById));
    assemblies.forEach((assembly) => byId.set(assembly.id, assembly));
    searchResults.forEach((assembly) => byId.set(assembly.id, assembly));
    return [...byId.values()];
  }, [assemblies, searchResults, seenById]);

  useEffect(() => {
    if (!isOpen) return;
    if (!selectedAssemblyId) return;
    if (detailById[selectedAssemblyId]) return;

    let active = true;
    void fetchEstimateAssembly(selectedAssemblyId)
      .then((detail) => {
        if (!active) return;
        setDetailById((previous) => ({
          ...previous,
          [selectedAssemblyId]: detail,
        }));
      })
      .catch(() => {
        if (!active) return;
        setActionError("Impossible de charger l'aperçu de l'ouvrage.");
      });

    return () => {
      active = false;
    };
  }, [detailById, isOpen, selectedAssemblyId]);

  const selectedDetail =
    selectedAssemblyId ? detailById[selectedAssemblyId] ?? null : null;
  const selectedAssembly = selectedAssemblyId
    ? knownAssemblies.find((assembly) => assembly.id === selectedAssemblyId) ?? null
    : null;

  function closePicker() {
    priceRequest.current = null;
    setIsLoadingPrices(false);
    onClose();
  }

  function toggleAssembly(assemblyId: string) {
    setActionError(null);
    setPriceOptionsFailed(false);
    if (selectedAssemblyIds.includes(assemblyId)) {
      const remaining = selectedAssemblyIds.filter((id) => id !== assemblyId);
      setSelectedAssemblyIds(remaining);
      setSelectedAssemblyId(remaining.at(-1) ?? null);
      return;
    }
    setSelectedAssemblyIds([...selectedAssemblyIds, assemblyId]);
    setSelectedAssemblyId(assemblyId);
  }

  /**
   * Inserts the kits in the order chosen. After the active line, each one lands right after it: they are sent in the
   * reverse order so that they read in the order chosen. A refused kit stops the rest; those already inserted leave
   * the selection.
   */
  async function insertKits(entries: Array<{ assemblyId: string; choices: KitPriceChoice[] }>) {
    setActionError(null);
    setIsInserting(true);
    const ordered = anchorItemId ? [...entries].reverse() : entries;
    const inserted: string[] = [];
    try {
      for (const entry of ordered) {
        if ((await onInsert(entry.assemblyId, entry.choices)) === false) {
          if (inserted.length > 0) {
            setActionError(`${inserted.length} ouvrage${inserted.length > 1 ? "s ont" : " a"} été ajouté${inserted.length > 1 ? "s" : ""} ; les suivants ne l'ont pas été.`);
          }
          return;
        }
        inserted.push(entry.assemblyId);
      }
      closePicker();
    } catch (error) {
      setActionError(userErrorMessage(error, "Impossible d'insérer l'ouvrage.", OUTCOME_UNKNOWN_MESSAGE));
    } finally {
      if (inserted.length > 0) {
        const remaining = selectedAssemblyIds.filter((id) => !inserted.includes(id));
        setSelectedAssemblyIds(remaining);
        if (selectedAssemblyId && inserted.includes(selectedAssemblyId)) setSelectedAssemblyId(remaining.at(-1) ?? null);
        setPriceOptions((current) => {
          if (!current) return null;
          const kits = current.kits.filter(({ assembly_id }) => !inserted.includes(assembly_id));
          return kits.length > 0 ? { ...current, kits } : null;
        });
      }
      setIsInserting(false);
    }
  }

  async function handleInsert() {
    if (selectedAssemblyIds.length === 0 || isInserting || isLoadingPrices) return;
    setActionError(null);
    const withReferencePrices = selectedAssemblyIds.map((assemblyId) => ({ assemblyId, choices: [] }));
    if (!loadPriceOptions) {
      await insertKits(withReferencePrices);
      return;
    }
    const request = Symbol();
    priceRequest.current = request;
    setPriceOptionsFailed(false);
    setIsLoadingPrices(true);
    let options: KitPriceOptions;
    try {
      options = await loadPriceOptions(selectedAssemblyIds);
    } catch (error) {
      if (priceRequest.current !== request) return;
      setPriceOptionsFailed(true);
      const failure = userErrorMessage(error, "Impossible de charger les prix des articles.", "Connexion interrompue.");
      setActionError(`${failure} Réessayez pour vérifier les prix avant l'ajout.`);
      return;
    } finally {
      if (priceRequest.current === request) setIsLoadingPrices(false);
    }
    if (priceRequest.current !== request) return;
    priceRequest.current = null;
    // Keep the direct path only when neither prices nor coefficients need review.
    if (!needsKitPriceReview(options)) {
      await insertKits(withReferencePrices);
      return;
    }
    setPriceOptions(options);
  }

  const insertLabel = selectedAssemblyIds.length > 1
    ? `Ajouter les ${selectedAssemblyIds.length} ouvrages`
    : selectedAssembly && selectedAssemblyIds.length === 1
      ? `Ajouter « ${selectedAssembly.name} » - ${formatAssemblyTargetPrice(selectedAssembly.targetPriceCents)}`
      : "Ajouter l'ouvrage";

  return (
    <Sheet
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) closePicker();
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={searchInputRef}
        className="gap-0 bg-surface p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-3xl"
      >
        <div className="flex shrink-0 items-start justify-between gap-4 border-b border-border px-card py-section-y">
          <div className="min-w-0">
            <SheetTitle className="text-lg font-semibold">Ajouter un ouvrage</SheetTitle>

            <p className="mt-1 text-xs font-medium text-foreground-secondary">
              Emplacement :{" "}
              {anchorLabel ??
                (anchorItemId ? "après la ligne active" : "à la fin du devis")}
            </p>
          </div>
          <SheetClose
            render={<Button variant="outline" size="md" className="shrink-0" />}
            aria-label="Fermer le sélecteur d'ouvrages"
          >
            Fermer
          </SheetClose>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-1 gap-0 overflow-hidden md:grid-cols-[300px_1fr]">
          <div className="min-h-0 border-b border-border md:border-r md:border-b-0">
            <div className="grid gap-2 p-4">
              <FieldLabel htmlFor="assembly-picker-search">Rechercher</FieldLabel>
              <Input
                ref={searchInputRef}
                id="assembly-picker-search"
                type="search"
                maxLength={URL_SEARCH_MAX_LENGTH}
                value={searchInput}
                onChange={(event) => setSearchInput(event.target.value)}
                placeholder="Nom, référence ou composant"
              />
            </div>
            <div className="max-h-[calc(100vh-220px)] overflow-auto px-2 pb-4">
              {isLoading || (isSearching && filteredAssemblies.length === 0) ? (
                <LoadingState className="py-4" />
              ) : loadError || searchError ? (
                <Alert variant="danger" className="mx-2">{(loadError ?? searchError).message}</Alert>
              ) : filteredAssemblies.length === 0 ? (
                <p className="px-4 py-4 text-sm text-muted-foreground">
                  Aucun ouvrage trouvé.
                </p>
              ) : (
                filteredAssemblies.map((assembly) => {
                  const isSelected = selectedAssemblyIds.includes(assembly.id);
                  const lineCost = assemblyCostGap(assembly);
                  return (
                    <button
                      key={assembly.id}
                      type="button"
                      aria-pressed={isSelected}
                      className={`mb-2 w-full rounded-control border px-4 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-primary motion-reduce:transition-none ${
                        isSelected
                          ? "border-primary bg-info-light"
                          : "border-border bg-surface hover:border-border-strong hover:bg-surface-subtle"
                      }`}
                      disabled={priceOptions !== null || isInserting || isLoadingPrices}
                      onClick={() => toggleAssembly(assembly.id)}
                    >
                      <span className="block font-medium text-foreground">{assembly.name}</span>
                      <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                        {assembly.referenceCode?.trim() ? <span className="font-mono">{assembly.referenceCode.trim()} -</span> : null}
                        <span>
                          {assembly.itemCount} composant{assembly.itemCount > 1 ? "s" : ""}
                        </span>
                        {assembly.unit ? <span>- {displayUnit(assembly.unit)}</span> : null}
                        {assembly.directCostCents !== undefined ? (
                          <span className="tabular-nums">
                            - coût direct {formatCurrency(assembly.directCostCents)}
                            {assembly.unit ? ` / ${displayUnit(assembly.unit)}` : ""}
                          </span>
                        ) : null}
                        {lineCost !== null ? <span className="tabular-nums text-warning">- lignes {formatCurrency(lineCost)}</span> : null}
                        <span className="tabular-nums">- {formatAssemblyTargetPrice(assembly.targetPriceCents)}</span>
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-col">
            {priceOptions ? (
              <KitPriceSourcesForm
                options={priceOptions}
                isInserting={isInserting}
                error={actionError}
                onBack={() => {
                  setPriceOptions(null);
                  setActionError(null);
                }}
                onConfirm={(entries) => void insertKits(entries)}
              />
            ) : (
            <>
            <div className="flex-1 overflow-auto p-4">
              {!selectedAssemblyId ? (
                <p className="text-sm text-muted-foreground">
                  Choisissez un ouvrage pour voir son coût.
                </p>
              ) : !selectedDetail ? (
                <LoadingState label="Chargement de l'aperçu…" className="justify-start py-0" />
              ) : (
                <div>
                  <h3 className="text-base font-semibold text-foreground">
                    {selectedDetail.name}
                  </h3>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {selectedDetail.description?.trim() || "Sans description"}
                  </p>

                  <dl className="mt-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
                    {[
                      { label: "Coût direct", value: formatCurrency(selectedDetail.directCostCents) },
                      { label: "Temps MO", value: `${formatHours(selectedDetail.averageTimeHours)} h` },
                      { label: "Prix cible HT", value: formatAssemblyTargetPrice(selectedDetail.targetPriceCents) },
                      { label: "Composants", value: String(selectedDetail.items.length) },
                    ].map((metric) => (
                      <div
                        key={metric.label}
                        className="rounded-control border border-border bg-surface-subtle px-4 py-2"
                      >
                        <dt className="text-xs text-muted-foreground">{metric.label}</dt>
                        <dd className="mt-1 font-semibold tabular-nums text-foreground">
                          {metric.value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <AssemblyCostGapNotice assembly={selectedDetail} className="mt-4" />

                  <div
                    className="mt-4 table-scroll rounded-control border border-border"
                    role="region"
                    aria-label="Composants de l'ouvrage"
                    tabIndex={0}
                  >
                    <table className="register-table" data-register="atelier">
                      <thead>
                        <tr>
                          <th scope="col">Pos.</th>
                          <th scope="col">Désignation</th>
                          <th scope="col">Unité</th>
                          <th scope="col" data-figure>K FO</th>
                          <th scope="col" data-figure>K MO</th>
                          <th scope="col" data-figure>Qté défaut</th>
                          <th scope="col" data-figure>Coût unitaire</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedDetail.items.map((item) => (
                          <tr key={item.id}>
                            <td className="font-mono">{item.position}</td>
                            <td className="min-w-48 whitespace-normal">{item.title}</td>
                            <td>{displayUnit(item.unit) || "-"}</td>
                            <td data-figure>{item.k_fo ?? 1}</td>
                            <td data-figure>{item.k_mo ?? 1}</td>
                            <td data-figure>{item.default_quantity ?? 1}</td>
                            <td data-figure>{formatCurrency(item.unit_cost_ht_cents)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            <div className="border-t border-border p-4">
              {actionError ? (
                <Alert variant="danger" className="mb-4">{actionError}</Alert>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-4">
                <Link
                  href="/dashboard/estimates/assemblies"
                  className={buttonVariants({ variant: "link", size: "sm" })}
                >
                  Gérer la bibliothèque d&apos;ouvrages
                </Link>
                <div className="flex flex-wrap items-center gap-4">
                  <Button
                    variant="outline"
                    size="lg"
                    onClick={closePicker}
                    disabled={isInserting}
                  >
                    Annuler
                  </Button>
                  <Button
                    size="lg"
                    className="max-w-full"
                    onClick={() => void handleInsert()}
                    disabled={selectedAssemblyIds.length === 0 || isReadOnly}
                    loading={isInserting || isLoadingPrices}
                  >
                    <span className="min-w-0 truncate">
                      {priceOptionsFailed ? "Réessayer la vérification des prix et K FO" : insertLabel}
                    </span>
                  </Button>
                </div>
              </div>
            </div>
            </>
            )}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
