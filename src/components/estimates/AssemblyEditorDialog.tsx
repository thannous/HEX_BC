"use client";

import { useEffect, useMemo, useState } from "react";
import { PlusIcon } from "lucide-react";

import { fetchApi } from "@/components/catalogue/api";
import type { CatalogueItem } from "@/components/catalogue/types";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";
import {
  countLinesWithoutReferencePrice,
  hasArticleReferencePrice,
  isArticleToChooseLine,
  LINE_HOURS_PER_UNIT_KEY,
  laborHoursForQuantity,
  readArticleLayingValues,
  readLineHoursPerUnit,
  roundedLaborHoursNote,
  withLineHoursPerUnit,
  type ArticleLayingValues,
  type AssemblyLinkedArticle,
} from "@/lib/estimates/assembly-article-link";
import type {
  CreateEstimateAssemblyPayload,
  EstimateAssemblyDetail,
  EstimateAssemblyItem,
  EstimateAssemblyLaborRole,
  EstimateAssemblySummary,
  EstimateAssemblySupplyType,
} from "@/lib/estimates/assemblies-client";

export type AssemblyEditorInput = {
  name: string;
  description?: string | null;
  referenceCode?: string | null;
  unit?: string | null;
  items: CreateEstimateAssemblyPayload["items"];
  members: NonNullable<CreateEstimateAssemblyPayload["members"]>;
};

type AssemblyCostType = EstimateAssemblyItem["cost_type"];

/**
 * An article a line starts from: a row of the catalogue search or of the Produits page, with its reference price
 * and its laying values (kits, lots 0 and B).
 */
export type AssemblyEditorArticle = {
  id: string;
  reference?: string | null;
  designation: string;
  unit?: string | null;
  unit_price_cents?: number | null;
  is_active?: boolean;
  [key: string]: unknown;
};

type AssemblyDraftItem = {
  key: string;
  title: string;
  unit: string;
  kFo: string;
  kMo: string;
  laborRoleId: string;
  supplyTypeId: string;
  defaultQuantity: string;
  laborHours: string;
  costType: AssemblyCostType;
  unitCostEuros: string;
  yieldValue: string;
  yieldUnit: string;
  sourceMetadata: unknown;
  /** The line's article: its cost is then the article's reference price, not typed. */
  productId: string | null;
  linkedArticle: AssemblyLinkedArticle | null;
  /**
   * Hours per unit from the article or the saved line, while they still determine the line's hours.
   * Typing the hours clears this rate.
   */
  laborHoursPerUnit: number | null;
  /** The linked article names a labour role of another member: it was not copied, the line says so. Not saved. */
  articleRoleNotTaken: boolean;
};

type AssemblyDraftMember = {
  key: string;
  childAssemblyId: string;
  quantity: string;
};

type AssemblyEditorDialogProps = {
  isSubmitting: boolean;
  initialValue?: EstimateAssemblyDetail | null;
  /** A new ouvrage starts with one line linked to each of these articles, at quantity 1 (« Créer un kit »). */
  initialArticles?: ReadonlyArray<AssemblyEditorArticle>;
  /** Why the caller could not save the ouvrage, shown in the editor that keeps its lines. */
  error?: string | null;
  laborRoles: EstimateAssemblyLaborRole[];
  supplyTypes: EstimateAssemblySupplyType[];
  availableAssemblies?: EstimateAssemblySummary[];
  onClose: () => void;
  onSubmit: (input: AssemblyEditorInput) => Promise<void> | void;
};

const COST_TYPE_OPTIONS: Array<{ value: AssemblyCostType; label: string }> = [
  { value: "material", label: "Fourniture" },
  { value: "labor", label: "Main-d’œuvre" },
  { value: "equipment", label: "Matériel" },
  { value: "subcontract", label: "Sous-traitance" },
];

/** Compact grid cells: borderless table look from `lg`, stacked fields below. */
const CELL_INPUT_CLASS =
  "px-2 lg:h-10 lg:rounded-none lg:border-0 lg:focus-visible:ring-2 lg:focus-visible:ring-inset lg:focus-visible:ring-primary";
const CELL_SELECT_CLASS = `${CELL_INPUT_CLASS} pr-8`;
const CELL_NUMBER_CLASS = `${CELL_INPUT_CLASS} text-right tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none`;
const FO_TINT_CLASS = "border-info-border bg-info-subtle focus-visible:border-info";
const MO_TINT_CLASS = "border-warning-border bg-warning-subtle focus-visible:border-warning";
const FO_HEADER_CLASS = "bg-info-light text-info";
const MO_HEADER_CLASS = "bg-warning-light text-warning";

function CellLabel({ htmlFor, children }: { htmlFor: string; children: React.ReactNode }) {
  return (
    <FieldLabel className="mb-1 text-xs lg:sr-only" htmlFor={htmlFor}>
      {children}
    </FieldLabel>
  );
}

function createEmptyItem(sequence: number): AssemblyDraftItem {
  return {
    key: `item-${Date.now()}-${sequence}`,
    title: "",
    unit: "",
    kFo: "1",
    kMo: "1",
    laborRoleId: "",
    supplyTypeId: "",
    defaultQuantity: "1",
    laborHours: "0",
    costType: "material",
    unitCostEuros: "0",
    yieldValue: "",
    yieldUnit: "",
    sourceMetadata: {},
    productId: null,
    linkedArticle: null,
    laborHoursPerUnit: null,
    articleRoleNotTaken: false,
  };
}

function toDraftItems(
  initialValue: EstimateAssemblyDetail | null | undefined
): AssemblyDraftItem[] {
  if (!initialValue) {
    return [createEmptyItem(1)];
  }

  return initialValue.items.map((item, index) => {
    const hasStoredLaborHours = typeof item.h_mo === "number";
    const isLegacyLaborItem =
      item.cost_type === "labor" && !hasStoredLaborHours;
    const defaultQuantity = isLegacyLaborItem ? 1 : item.default_quantity;
    const laborHours = hasStoredLaborHours
      ? item.h_mo
      : item.cost_type === "labor"
        ? (item.default_quantity ?? 0)
        : 0;

    return {
      key: `${item.id}-${index}`,
      title: item.title ?? "",
      unit: item.unit ?? "",
      kFo: String(item.k_fo ?? 1),
      kMo: String(item.k_mo ?? 1),
      laborRoleId: item.labor_role_id ?? "",
      supplyTypeId: item.supply_type_id ?? "",
      defaultQuantity:
        defaultQuantity === null || defaultQuantity === undefined
          ? ""
          : String(defaultQuantity),
      laborHours: String(laborHours),
      costType: item.cost_type ?? "material",
      unitCostEuros: String((item.unit_cost_ht_cents ?? 0) / 100),
      yieldValue:
        item.yield_value === null || item.yield_value === undefined
          ? ""
          : String(item.yield_value),
      yieldUnit: item.yield_unit ?? "",
      sourceMetadata: item.source_metadata ?? {},
      productId: item.product_id ?? null,
      linkedArticle: item.linked_article ?? null,
      laborHoursPerUnit: readLineHoursPerUnit(metadataRecord(item.source_metadata), defaultQuantity ?? 1, laborHours),
      articleRoleNotTaken: false,
    };
  });
}

/** The article a catalogue suggestion stands for (the search returns validated articles of the company). */
function toLinkedArticle(item: AssemblyEditorArticle): AssemblyLinkedArticle {
  const unitPriceCents = typeof item.unit_price_cents === "number" ? item.unit_price_cents : 0;
  const validationId = typeof item.reference_price_validation_id === "string" ? item.reference_price_validation_id : null;
  return {
    id: item.id,
    reference: item.reference?.trim() || null,
    designation: item.designation,
    unit: item.unit?.trim() || null,
    unit_price_cents: unitPriceCents,
    has_reference_price: hasArticleReferencePrice({ unit_price_cents: unitPriceCents, reference_price_validation_id: validationId }),
    is_active: item.is_active !== false,
  };
}

/** Links the line to the article (or replaces its article): its cost becomes the reference price. */
function linkToArticle(item: AssemblyDraftItem, article: AssemblyLinkedArticle): Partial<AssemblyDraftItem> {
  return {
    title: article.designation,
    unit: article.unit || item.unit,
    unitCostEuros: String(article.unit_price_cents / 100),
    productId: article.id,
    linkedArticle: article,
  };
}

/** The quantity a line's hours are for: an empty quantity is saved as none, which an estimate reads as 1. */
function readLineQuantity(item: Pick<AssemblyDraftItem, "defaultQuantity">) {
  return Math.max(readFiniteNumber(item.defaultQuantity, 1), 0);
}

/**
 * Kits, lot 0: the line takes the laying values the article carries (hours = hours per unit × the line's quantity,
 * role, K FO, K MO) and keeps its own where the article has none. A copy at link, editable on the line. Labour roles
 * belong to each member: a role outside the editor's list is not taken.
 */
function copyLayingValues(
  item: AssemblyDraftItem,
  laying: ArticleLayingValues,
  laborRoles: ReadonlyArray<Pick<EstimateAssemblyLaborRole, "id">>
): Partial<AssemblyDraftItem> {
  const patch: Partial<AssemblyDraftItem> = { laborHoursPerUnit: laying.labor_hours_per_unit };
  if (laying.labor_hours_per_unit !== null) {
    patch.laborHours = String(laborHoursForQuantity(laying.labor_hours_per_unit, readLineQuantity(item)).hours);
  }
  const roleTaken = Boolean(laying.labor_role_id) && laborRoles.some((role) => role.id === laying.labor_role_id);
  if (roleTaken && laying.labor_role_id) patch.laborRoleId = laying.labor_role_id;
  patch.articleRoleNotTaken = Boolean(laying.labor_role_id) && !roleTaken;
  if (laying.default_k_fo !== null) {
    patch.kFo = String(laying.default_k_fo);
    patch.sourceMetadata = { ...metadataRecord(item.sourceMetadata), k_fo_manual: true };
  }
  if (laying.default_k_mo !== null) patch.kMo = String(laying.default_k_mo);
  return patch;
}

/** A catalogue suggestion picked for the line: linked to its article, with the article's laying values. */
function linkToCatalogueItem(
  item: AssemblyDraftItem,
  suggestion: AssemblyEditorArticle,
  laborRoles: ReadonlyArray<Pick<EstimateAssemblyLaborRole, "id">>
): Partial<AssemblyDraftItem> {
  return {
    ...linkToArticle(item, toLinkedArticle(suggestion)),
    ...copyLayingValues(item, readArticleLayingValues(suggestion), laborRoles),
  };
}

/** A new line linked to the article, at quantity 1: its designation, unit, reference price and laying values. */
function toArticleLine(
  article: AssemblyEditorArticle,
  sequence: number,
  laborRoles: ReadonlyArray<Pick<EstimateAssemblyLaborRole, "id">>
): AssemblyDraftItem {
  const empty = { ...createEmptyItem(sequence), key: `article-${article.id}-${Date.now()}-${sequence}` };
  return { ...empty, ...linkToCatalogueItem(empty, article, laborRoles) };
}

/** The empty line a new ouvrage opens with, untouched: articles added at once take its place. */
function isBlankItem(item: AssemblyDraftItem) {
  return (
    item.title.trim() === "" &&
    item.productId === null &&
    item.unit.trim() === "" &&
    item.laborRoleId === "" &&
    item.supplyTypeId === "" &&
    readFiniteNumber(item.kFo, 1) === 1 &&
    readFiniteNumber(item.kMo, 1) === 1 &&
    readFiniteNumber(item.unitCostEuros, 0) === 0 &&
    readFiniteNumber(item.laborHours, 0) === 0
  );
}

/** The article's hours per unit are lost (a zero quantity): says so. Null otherwise. */
function roundedArticleHoursNote(item: AssemblyDraftItem) {
  if (item.productId === null || item.laborHoursPerUnit === null) return null;
  return roundedLaborHoursNote(item.laborHoursPerUnit, readLineQuantity(item));
}

/** A draft line as the « sans prix de référence » count and the « à choisir » mark read it. */
function toCountedLine(item: AssemblyDraftItem) {
  return {
    linked_article: item.linkedArticle,
    product_id: item.productId,
    unit_cost_ht_cents: Math.round(Math.max(readFiniteNumber(item.unitCostEuros, 0), 0) * 100),
    source_metadata: item.sourceMetadata,
  };
}

function metadataRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function withoutLineHoursPerUnit(value: unknown) {
  const record = metadataRecord(value);
  if (!(LINE_HOURS_PER_UNIT_KEY in record)) return value;
  const rest = { ...record };
  delete rest[LINE_HOURS_PER_UNIT_KEY];
  return rest;
}

/** « Délier »: a free line that keeps the values it had. */
const UNLINKED: Partial<AssemblyDraftItem> = { productId: null, linkedArticle: null, laborHoursPerUnit: null, articleRoleNotTaken: false };

function toDraftMembers(
  initialValue: EstimateAssemblyDetail | null | undefined
): AssemblyDraftMember[] {
  return (initialValue?.members ?? []).map((member, index) => ({
    key: `${member.id}-${index}`,
    childAssemblyId: member.child_assembly_id,
    quantity: String(member.quantity),
  }));
}


function readFiniteNumber(value: string, fallback: number) {
  const normalized = value.trim().replace(",", ".");
  const parsed = Number.parseFloat(normalized);
  return Number.isFinite(parsed) ? parsed : fallback;
}


function formatHourlyRate(cents: number) {
  return `${formatEUR(cents)}/h`;
}

function computeDraftDirectCost(
  item: AssemblyDraftItem,
  laborRoles: EstimateAssemblyLaborRole[]
) {
  const quantity = Math.max(readFiniteNumber(item.defaultQuantity, 0), 0);
  const laborHours = Math.max(readFiniteNumber(item.laborHours, 0), 0);
  const unitCostCents = Math.round(
    Math.max(readFiniteNumber(item.unitCostEuros, 0), 0) * 100
  );
  const supplyCostCents =
    item.costType === "labor"
      ? 0
      : Math.round(
          quantity *
            unitCostCents *
            Math.max(readFiniteNumber(item.kFo, 1), 0)
        );
  const selectedLaborRateCents =
    laborRoles.find((role) => role.id === item.laborRoleId)?.hourly_rate_cents ??
    (item.costType === "labor" ? unitCostCents : 0);
  const laborCostCents = Math.round(
    laborHours *
      selectedLaborRateCents *
      Math.max(readFiniteNumber(item.kMo, 1), 0)
  );

  return supplyCostCents + laborCostCents;
}

/** Under a linked line's designation: its article, « Prix de référence » or « Sans prix de référence », « Délier ». */
function LinkedArticleNote({
  article,
  lineNumber,
  disabled,
  onUnlink,
}: {
  article: AssemblyLinkedArticle | null;
  lineNumber: number;
  disabled: boolean;
  onUnlink: () => void;
}) {
  const missing = article !== null && !article.has_reference_price;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 px-2 pb-1 text-xs text-muted-foreground">
      <span className="font-mono">{article?.reference ?? "Article lié"}</span>
      {missing ? (
        <span className="font-medium text-warning">Sans prix de référence</span>
      ) : (
        <span>
          Prix de référence
          {article ? ` ${formatEUR(article.unit_price_cents)}` : ""}
        </span>
      )}
      {article && !article.is_active ? <span>Article archivé</span> : null}
      <Button
        variant="link"
        size="xs"
        className="text-xs"
        onClick={onUnlink}
        disabled={disabled}
        aria-label={`Délier l’article de la ligne ${lineNumber}`}
      >
        Délier
      </Button>
    </div>
  );
}

type AssemblyCatalogueInputProps = {
  id: string;
  className: string;
  value: string;
  searchEnabled: boolean;
  onChange: (value: string) => void;
  onSelect: (item: CatalogueItem) => void;
};

function formatCatalogueOptionLabel(item: CatalogueItem) {
  const details = [item.reference, item.unit]
    .filter((value): value is string => Boolean(value?.trim()))
    .join(" · ");
  const price =
    typeof item.unit_price_cents === "number"
      ? formatEUR(item.unit_price_cents)
      : null;
  return [details, price].filter(Boolean).join(" · ");
}

function toCatalogueRecoveryQuery(title: string) {
  return title
    .replace(/[%_,]/g, " ")
    .trim()
    .split(/\s+/)
    .slice(0, 3)
    .join(" ");
}

/** The catalogue search of a line (validated articles of the company), also used by the size variants' grid. */
export function AssemblyCatalogueInput({
  id,
  className,
  value,
  searchEnabled,
  onChange,
  onSelect,
}: AssemblyCatalogueInputProps) {
  const [suggestions, setSuggestions] = useState<CatalogueItem[]>([]);
  const [resolvedQuery, setResolvedQuery] = useState("");
  const [isFocused, setIsFocused] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const listId = `${id}-catalogue-list`;
  const hintId = `${id}-catalogue-hint`;
  const normalizedQuery = value.trim();
  const canSearch = searchEnabled && isFocused && normalizedQuery.length >= 2;
  const visibleSuggestions =
    canSearch && resolvedQuery === normalizedQuery ? suggestions : [];
  const visibleError =
    canSearch && resolvedQuery === normalizedQuery ? searchError : null;

  useEffect(() => {
    if (!canSearch) return;

    const query = normalizedQuery;
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      setIsLoading(true);
      setSearchError(null);
      const searchParams = new URLSearchParams({
        search: query,
        limit: "8",
        // TI-690: an exact match prices the component without a click; a draft article must not.
        validated_only: "true",
      });

      void fetchApi<{ items: CatalogueItem[] }>(
        `/api/catalogue?${searchParams.toString()}`,
        { signal: abortController.signal }
      )
        .then((payload) => {
          setSuggestions(payload.items ?? []);
          setResolvedQuery(query);
        })
        .catch((error: unknown) => {
          if (abortController.signal.aborted) return;
          setSuggestions([]);
          setResolvedQuery(query);
          setSearchError(
            error instanceof Error
              ? error.message
              : "Impossible de rechercher dans le catalogue."
          );
        })
        .finally(() => {
          if (!abortController.signal.aborted) setIsLoading(false);
        });
    }, 300);

    return () => {
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [canSearch, normalizedQuery]);

  return (
    <>
      <Input
        id={id}
        size="sm"
        className={className}
        value={value}
        list={searchEnabled ? listId : undefined}
        aria-describedby={searchEnabled ? hintId : undefined}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        onChange={(event) => {
          const nextValue = event.target.value;
          onChange(nextValue);
          const exactMatch = visibleSuggestions.find(
            (suggestion) =>
              suggestion.designation.trim().toLocaleLowerCase("fr") ===
              nextValue.trim().toLocaleLowerCase("fr")
          );
          if (exactMatch) onSelect(exactMatch);
        }}
        placeholder={
          searchEnabled ? "Rechercher une désignation" : "Désignation"
        }
        autoComplete="off"
      />
      {searchEnabled ? (
        <>
          <datalist id={listId}>
            {visibleSuggestions.map((suggestion) => (
              <option
                key={suggestion.id}
                value={suggestion.designation}
                label={formatCatalogueOptionLabel(suggestion)}
              />
            ))}
          </datalist>
          <span id={hintId} className="sr-only">
            Saisissez au moins 2 caractères pour rechercher dans le catalogue.
          </span>
          <span className="sr-only" aria-live="polite">
            {canSearch && isLoading
              ? "Recherche catalogue en cours."
              : visibleError
                ? visibleError
                : visibleSuggestions.length > 0
                  ? `${visibleSuggestions.length} suggestion${visibleSuggestions.length > 1 ? "s" : ""} catalogue.`
                  : ""}
          </span>
        </>
      ) : null}
    </>
  );
}

const MAX_ASSEMBLY_LINES = 50;

function plural(count: number, one: string, many: string) {
  return `${count.toLocaleString("fr-FR")} ${count > 1 ? many : one}`;
}

/**
 * « Ajouter plusieurs articles » (kits, lot B): searches the company's validated articles, as the line search does,
 * and adds the articles ticked as linked lines at once. The ticks are kept from one search to the next.
 */
function AssemblyArticlesPicker({
  room,
  disabled,
  onAdd,
  onClose,
}: {
  room: number;
  disabled: boolean;
  onAdd: (articles: CatalogueItem[]) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CatalogueItem[]>([]);
  const [resolvedQuery, setResolvedQuery] = useState("");
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [chosen, setChosen] = useState<ReadonlyMap<string, CatalogueItem>>(new Map());
  const normalizedQuery = query.trim();
  const canSearch = normalizedQuery.length >= 2;
  const visibleResults = canSearch && resolvedQuery === normalizedQuery ? results : [];

  useEffect(() => {
    if (!canSearch) return;
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      setIsLoading(true);
      setSearchError(null);
      const searchParams = new URLSearchParams({ search: normalizedQuery, limit: "20", validated_only: "true" });
      void fetchApi<{ items: CatalogueItem[] }>(`/api/catalogue?${searchParams.toString()}`, {
        signal: abortController.signal,
      })
        .then((payload) => {
          setResults(payload.items ?? []);
          setResolvedQuery(normalizedQuery);
        })
        .catch((error: unknown) => {
          if (abortController.signal.aborted) return;
          setResults([]);
          setResolvedQuery(normalizedQuery);
          setSearchError(error instanceof Error ? error.message : "Impossible de rechercher dans le catalogue.");
        })
        .finally(() => {
          if (!abortController.signal.aborted) setIsLoading(false);
        });
    }, 300);
    return () => {
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [canSearch, normalizedQuery]);

  function toggle(article: CatalogueItem, checked: boolean) {
    setChosen((previous) => {
      const next = new Map(previous);
      if (checked) next.set(article.id, article);
      else next.delete(article.id);
      return next;
    });
  }

  const tooMany = chosen.size > room;
  return (
    <section
      aria-labelledby="assembly-articles-picker-title"
      className="grid gap-3 rounded-control border border-border bg-surface-subtle p-4"
    >
      <h3 id="assembly-articles-picker-title" className="text-sm font-semibold text-foreground">
        Ajouter plusieurs articles
      </h3>
      <div className="grid gap-2">
        <FieldLabel htmlFor="assembly-articles-picker-search">Rechercher des articles du catalogue</FieldLabel>
        <Input
          id="assembly-articles-picker-search"
          value={query}
          autoComplete="off"
          placeholder="Désignation ou référence, 2 caractères au moins"
          onChange={(event) => setQuery(event.target.value)}
          // Enter searches as typing does; it must not save the ouvrage.
          onKeyDown={(event) => {
            if (event.key === "Enter") event.preventDefault();
          }}
        />
      </div>
      <p className="text-xs text-muted-foreground" aria-live="polite">
        {canSearch && isLoading
          ? "Recherche catalogue en cours."
          : searchError && canSearch
            ? searchError
            : canSearch && resolvedQuery === normalizedQuery && visibleResults.length === 0
              ? "Aucun article validé ne correspond."
              : "Seuls les articles validés de l’entreprise sont proposés."}
      </p>
      {visibleResults.length > 0 ? (
        <ul className="grid max-h-72 gap-1 overflow-y-auto rounded-control border border-border bg-surface p-2">
          {visibleResults.map((article) => {
            const linked = toLinkedArticle(article);
            const label = linked.reference ? `${article.designation} (${linked.reference})` : article.designation;
            return (
              <li key={article.id}>
                <label className="flex items-center gap-3 rounded-control px-2 py-1 text-sm hover:bg-surface-subtle">
                  <input
                    type="checkbox"
                    className="size-4 accent-primary"
                    aria-label={`Choisir ${label}`}
                    checked={chosen.has(article.id)}
                    disabled={disabled}
                    onChange={(event) => toggle(article, event.currentTarget.checked)}
                  />
                  <span className="min-w-0 flex-1 truncate">{article.designation}</span>
                  <span className="font-mono text-xs text-muted-foreground">{linked.reference ?? ""}</span>
                  <span className={cn("whitespace-nowrap text-xs tabular-nums", !linked.has_reference_price && "text-warning")}>
                    {linked.has_reference_price ? formatEUR(linked.unit_price_cents) : "Sans prix de référence"}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      ) : null}
      {tooMany ? (
        <p className="text-xs font-medium text-warning">
          {`${MAX_ASSEMBLY_LINES} lignes au plus par ouvrage : ${plural(room, "place restante", "places restantes")}.`}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={disabled || chosen.size === 0 || tooMany}
          onClick={() => onAdd(Array.from(chosen.values()))}
        >
          {`Ajouter ${plural(chosen.size, "article", "articles")}`}
        </Button>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={onClose}>
          Fermer
        </Button>
      </div>
    </section>
  );
}

export function AssemblyEditorDialog({
  isSubmitting,
  initialValue,
  initialArticles,
  error = null,
  laborRoles,
  supplyTypes,
  availableAssemblies = [],
  onClose,
  onSubmit,
}: AssemblyEditorDialogProps) {
  const isEditMode = Boolean(initialValue);
  const [name, setName] = useState(() => initialValue?.name ?? "");
  const [description, setDescription] = useState(
    () => initialValue?.description ?? ""
  );
  const [referenceCode, setReferenceCode] = useState(
    () => initialValue?.referenceCode ?? ""
  );
  const [assemblyUnit, setAssemblyUnit] = useState(
    () => initialValue?.unit ?? ""
  );
  const [items, setItems] = useState<AssemblyDraftItem[]>(() =>
    !initialValue && initialArticles && initialArticles.length > 0
      ? initialArticles.map((article, index) => toArticleLine(article, index + 1, laborRoles))
      : toDraftItems(initialValue)
  );
  const [isArticlesPickerOpen, setIsArticlesPickerOpen] = useState(false);
  const [members, setMembers] = useState<AssemblyDraftMember[]>(() =>
    toDraftMembers(initialValue)
  );
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialValue) return;

    const initialItems = toDraftItems(initialValue);
    const candidates = initialItems
      .map((item, index) => ({ index, item }))
      .filter(
        ({ item }) =>
          item.costType !== "labor" &&
          !item.productId &&
          readFiniteNumber(item.unitCostEuros, 0) === 0 &&
          item.title.trim().length >= 2
      );
    if (candidates.length === 0) return;

    const abortController = new AbortController();
    let cancelled = false;

    void Promise.all(
      candidates.map(async ({ index, item }) => {
        const searchParams = new URLSearchParams({
          search: toCatalogueRecoveryQuery(item.title),
          limit: "8",
          validated_only: "true",
        });

        try {
          const payload = await fetchApi<{ items: CatalogueItem[] }>(
            `/api/catalogue?${searchParams.toString()}`,
            { signal: abortController.signal }
          );
          const exactMatch = (payload.items ?? []).find(
            (suggestion) =>
              suggestion.designation.trim().toLocaleLowerCase("fr") ===
              item.title.trim().toLocaleLowerCase("fr")
          );
          if (
            !exactMatch ||
            typeof exactMatch.unit_price_cents !== "number" ||
            exactMatch.unit_price_cents <= 0
          ) {
            return null;
          }
          return { index, item, catalogueItem: exactMatch };
        } catch {
          return null;
        }
      })
    ).then((recoveries) => {
      if (cancelled) return;
      setItems((previous) =>
        previous.map((item, index) => {
          const recovery = recoveries.find((entry) => entry?.index === index);
          if (
            !recovery ||
            item.productId ||
            item.title.trim().toLocaleLowerCase("fr") !==
              recovery.item.title.trim().toLocaleLowerCase("fr") ||
            readFiniteNumber(item.unitCostEuros, 0) !== 0
          ) {
            return item;
          }
          // The exact designation names the article: the line is linked to it, its title and unit kept.
          return {
            ...item,
            ...linkToArticle(item, toLinkedArticle(recovery.catalogueItem)),
            title: item.title,
            unit: item.unit || recovery.catalogueItem.unit?.trim() || "",
          };
        })
      );
    });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [initialValue]);

  const modalTitle = isEditMode ? "Modifier l'ouvrage" : "Nouvel ouvrage";
  const linesWithoutReferencePrice = countLinesWithoutReferencePrice(items.map(toCountedLine));
  const assemblyMetricsById = useMemo(() => {
    const metrics = new Map<
      string,
      { directCostCents: number; laborHours: number }
    >();

    availableAssemblies.forEach((assembly) => {
      metrics.set(assembly.id, {
        directCostCents: assembly.directCostCents ?? 0,
        laborHours: assembly.averageTimeHours ?? 0,
      });
    });
    (initialValue?.members ?? []).forEach((member) => {
      if (!member.child_assembly || metrics.has(member.child_assembly_id)) {
        return;
      }
      metrics.set(member.child_assembly_id, {
        directCostCents: member.child_assembly.ds_cents,
        laborHours: member.child_assembly.avg_time_hours ?? 0,
      });
    });
    return metrics;
  }, [availableAssemblies, initialValue]);

  const directCostCents = useMemo(
    () =>
      items.reduce(
        (total, item) => total + computeDraftDirectCost(item, laborRoles),
        0
      ) +
      members.reduce((total, member) => {
        const quantity = Math.max(readFiniteNumber(member.quantity, 0), 0);
        return (
          total +
          quantity *
            (assemblyMetricsById.get(member.childAssemblyId)
              ?.directCostCents ?? 0)
        );
      }, 0),
    [assemblyMetricsById, items, laborRoles, members]
  );
  const laborHours = useMemo(
    () =>
      items.reduce(
        (total, item) =>
          total + Math.max(readFiniteNumber(item.laborHours, 0), 0),
        0
      ) +
      members.reduce((total, member) => {
        const quantity = Math.max(readFiniteNumber(member.quantity, 0), 0);
        return (
          total +
          quantity *
            (assemblyMetricsById.get(member.childAssemblyId)?.laborHours ?? 0)
        );
      }, 0),
    [assemblyMetricsById, items, members]
  );

  function updateItem(index: number, patch: Partial<AssemblyDraftItem>) {
    setItems((previous) =>
      previous.map((item, itemIndex) =>
        itemIndex === index ? { ...item, ...patch } : item
      )
    );
  }

  function updateCostType(index: number, costType: AssemblyCostType) {
    // A labour line carries an hourly rate, never an article price: it is unlinked.
    updateItem(index, costType === "labor" ? { costType, ...UNLINKED } : { costType });
  }

  function addItem() {
    setItems((previous) => [
      ...previous,
      createEmptyItem(previous.length + 1),
    ]);
  }

  function addArticles(articles: ReadonlyArray<AssemblyEditorArticle>) {
    setItems((previous) => {
      const kept = previous.filter((item) => !isBlankItem(item));
      return [
        ...kept,
        ...articles.map((article, index) => toArticleLine(article, kept.length + index + 1, laborRoles)),
      ];
    });
    setIsArticlesPickerOpen(false);
  }

  function removeItem(index: number) {
    setItems((previous) =>
      previous.filter((_, itemIndex) => itemIndex !== index)
    );
  }

  function addMember() {
    setMembers((previous) => [
      ...previous,
      {
        key: `member-${Date.now()}-${previous.length + 1}`,
        childAssemblyId: "",
        quantity: "1",
      },
    ]);
  }

  function updateMember(index: number, patch: Partial<AssemblyDraftMember>) {
    setMembers((previous) =>
      previous.map((member, memberIndex) =>
        memberIndex === index ? { ...member, ...patch } : member
      )
    );
  }

  function removeMember(index: number) {
    setMembers((previous) =>
      previous.filter((_, memberIndex) => memberIndex !== index)
    );
  }


  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) return;

    const trimmedName = name.trim();
    if (!trimmedName) {
      setValidationError("Le nom de l'ouvrage est obligatoire.");
      return;
    }
    if (items.length > MAX_ASSEMBLY_LINES) {
      setValidationError("L'ouvrage ne peut pas contenir plus de 50 lignes.");
      return;
    }
    if (members.length > 20) {
      setValidationError(
        "L'ouvrage ne peut pas contenir plus de 20 sous-ouvrages."
      );
      return;
    }
    if (items.length + members.length === 0) {
      setValidationError(
        "L'ouvrage doit contenir au moins une ligne ou un sous-ouvrage."
      );
      return;
    }

    const payloadItems: AssemblyEditorInput["items"] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const title = item.title.trim();
      if (!title) {
        setValidationError(
          `La désignation de la ligne ${index + 1} est obligatoire.`
        );
        return;
      }


      payloadItems.push({
        title,
        unit: item.unit.trim() || null,
        kFo: Math.max(readFiniteNumber(item.kFo, 1), 0),
        kMo: Math.max(readFiniteNumber(item.kMo, 1), 0),
        laborRoleId: item.laborRoleId.trim() || null,
        supplyTypeId: item.supplyTypeId.trim() || null,
        defaultQuantity: item.defaultQuantity.trim()
          ? Math.max(readFiniteNumber(item.defaultQuantity, 1), 0)
          : null,
        laborHours: Math.max(readFiniteNumber(item.laborHours, 0), 0),
        position: index + 1,
        costType: item.costType,
        unitCostHtCents: Math.round(
          Math.max(readFiniteNumber(item.unitCostEuros, 0), 0) * 100
        ),
        yieldValue: item.yieldValue.trim()
          ? Math.max(readFiniteNumber(item.yieldValue, 0), 0)
          : null,
        yieldUnit: item.yieldUnit.trim() || null,
        // Hours from the article's hours per unit: the line keeps them, which its hours may only round.
        sourceMetadata: item.productId !== null && item.laborHoursPerUnit !== null
          ? withLineHoursPerUnit(metadataRecord(item.sourceMetadata), item.laborHoursPerUnit)
          : item.sourceMetadata,
        productId: item.productId,
      });
    }

    const payloadMembers: AssemblyEditorInput["members"] = [];
    const selectedAssemblyIds = new Set<string>();

    for (let index = 0; index < members.length; index += 1) {
      const member = members[index];
      if (!member.childAssemblyId) {
        setValidationError(
          `Sélectionnez le sous-ouvrage de la ligne ${index + 1}.`
        );
        return;
      }
      if (selectedAssemblyIds.has(member.childAssemblyId)) {
        setValidationError("Un sous-ouvrage ne peut être ajouté qu'une fois.");
        return;
      }
      selectedAssemblyIds.add(member.childAssemblyId);
      payloadMembers.push({
        childAssemblyId: member.childAssemblyId,
        quantity: Math.max(readFiniteNumber(member.quantity, 1), 0),
        position: items.length + index + 1,
      });
    }


    setValidationError(null);
    await onSubmit({
      name: trimmedName,
      description: description.trim() || null,
      referenceCode: referenceCode.trim() || null,
      unit: assemblyUnit.trim() || null,
      items: payloadItems,
      members: payloadMembers,
    });
  }

  return (
    <Dialog
      open
      closeOnOutsidePress={false}
      onOpenChange={(open) => {
        if (!open && !isSubmitting) onClose();
      }}
    >
      <DialogContent size="full" className="gap-0 overflow-hidden p-0 sm:max-w-6xl sm:p-0">
        <DialogHeader className="shrink-0 border-b border-border px-card py-section-y pr-(--reserve-dialog-close)">
          <DialogTitle>{modalTitle}</DialogTitle>
          <DialogDescription>
            Définissez les composants, leurs coûts et le temps de main-d’œuvre.
          </DialogDescription>
        </DialogHeader>

        <form
          id="assembly-editor-form"
          className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4 sm:p-6"
          onSubmit={handleSubmit}
        >
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
            <div className="grid gap-2 md:col-span-2">
              <FieldLabel htmlFor="assembly-name">Nom de l&apos;ouvrage *</FieldLabel>
              <Input
                id="assembly-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
            </div>
            <div className="grid gap-2">
              <FieldLabel htmlFor="assembly-reference-code">Code / référence</FieldLabel>
              <Input
                id="assembly-reference-code"
                value={referenceCode}
                onChange={(event) => setReferenceCode(event.target.value)}
                placeholder="Ex. MAC-CLOI-048"
              />
            </div>
            <div className="grid gap-2">
              <FieldLabel htmlFor="assembly-unit">Unité de l&apos;ouvrage</FieldLabel>
              <Input
                id="assembly-unit"
                value={assemblyUnit}
                onChange={(event) => setAssemblyUnit(event.target.value)}
                placeholder="u, ml, m²…"
              />
            </div>
            <div className="grid gap-2 md:col-span-2 xl:col-span-4">
              <FieldLabel htmlFor="assembly-description">Description</FieldLabel>
              <Input
                id="assembly-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder="Optionnel"
              />
            </div>
          </div>

          <dl className="grid gap-2 rounded-control border border-border bg-surface-subtle px-4 py-2 sm:grid-cols-3">
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Coût direct estimé
              </dt>
              <dd className="text-base font-semibold tabular-nums text-foreground">
                {formatEUR(directCostCents)}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Temps MO total
              </dt>
              <dd className="text-base font-semibold tabular-nums text-foreground">
                {new Intl.NumberFormat("fr-FR", {
                  maximumFractionDigits: 2,
                }).format(laborHours)} h
              </dd>
            </div>
            <div>
              <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                Contenu
              </dt>
              <dd className="text-base font-semibold text-foreground">
                {items.length} ligne(s) · {members.length} sous-ouvrage(s)
              </dd>
              {linesWithoutReferencePrice > 0 ? (
                <dd className="text-sm font-medium text-warning">
                  {linesWithoutReferencePrice} {linesWithoutReferencePrice > 1 ? "lignes" : "ligne"} sans prix de référence
                </dd>
              ) : null}
            </div>
          </dl>

          <div
            data-testid="assembly-items-grid"
            className="relative overflow-x-auto rounded-control border border-border bg-surface"
            role="region"
            aria-label="Lignes de l’ouvrage"
            tabIndex={0}
          >
            <div
              data-testid="assembly-items-header"
              className="hidden min-w-[1100px] grid-cols-[minmax(240px,1fr)_90px_52px_72px_82px_96px_64px_72px_112px_64px_90px_64px] items-stretch gap-0 bg-surface-subtle p-0 text-micro font-semibold uppercase tracking-wide text-muted-foreground lg:grid lg:[&>span]:flex lg:[&>span]:h-10 lg:[&>span]:items-center lg:[&>span]:border-r lg:[&>span]:border-border lg:[&>span]:px-2 lg:[&>span:last-child]:border-r-0"
            >
              <span>Désignation</span>
              <span>Type</span>
              <span>Unité</span>
              <span>Qté</span>
              <span className={FO_HEADER_CLASS}>PR FO</span>
              <span className={FO_HEADER_CLASS}>Famille FO</span>
              <span className={FO_HEADER_CLASS}>K FO</span>
              <span className={MO_HEADER_CLASS}>H MO</span>
              <span className={MO_HEADER_CLASS}>Rôle MO</span>
              <span className={MO_HEADER_CLASS}>K MO</span>
              <span>Total ligne</span>
              <span aria-hidden="true" />
            </div>

            <div className="divide-y divide-border">
              {items.map((item, index) => {
                const rowPrefix = `assembly-item-${index}`;
                const isLabor = item.costType === "labor";
                return (
                  <section
                    key={item.key}
                    data-testid="assembly-item-row"
                    className="grid gap-4 bg-surface p-4 sm:grid-cols-2 lg:min-w-[1100px] lg:grid-cols-[minmax(240px,1fr)_90px_52px_72px_82px_96px_64px_72px_112px_64px_90px_64px] lg:items-stretch lg:gap-0 lg:p-0 lg:[&>div]:min-w-0 lg:[&>div]:border-r lg:[&>div]:border-border"
                    aria-labelledby={`${rowPrefix}-title`}
                  >
                    <h3
                      id={`${rowPrefix}-title`}
                      className="col-span-full text-sm font-semibold text-foreground lg:sr-only"
                    >
                      Ligne {index + 1}
                    </h3>

                    <div className="sm:col-span-2 lg:col-span-1">
                      <CellLabel htmlFor={`${rowPrefix}-title-input`}>Désignation *</CellLabel>
                      <AssemblyCatalogueInput
                        id={`${rowPrefix}-title-input`}
                        className={CELL_INPUT_CLASS}
                        value={item.title}
                        searchEnabled={!isLabor}
                        onChange={(title) => updateItem(index, { title })}
                        onSelect={(suggestion) =>
                          updateItem(index, linkToCatalogueItem(item, suggestion, laborRoles))
                        }
                      />
                      {item.productId ? (
                        <LinkedArticleNote
                          article={item.linkedArticle}
                          lineNumber={index + 1}
                          disabled={isSubmitting}
                          onUnlink={() => updateItem(index, UNLINKED)}
                        />
                      ) : null}
                      {isArticleToChooseLine(toCountedLine(item)) ? (
                        <p className="px-2 pb-1 text-xs font-medium text-warning">
                          Article à choisir : liez la ligne à un article du catalogue ou saisissez son coût.
                        </p>
                      ) : null}
                      {roundedArticleHoursNote(item) ? (
                        <p className="px-2 pb-1 text-xs font-medium text-warning">{roundedArticleHoursNote(item)}</p>
                      ) : null}
                      {item.articleRoleNotTaken && item.laborRoleId === "" ? (
                        <p className="px-2 pb-1 text-xs font-medium text-warning">
                          Rôle de main-d’œuvre de l’article non repris : il n’est pas dans votre liste. Choisissez un rôle.
                        </p>
                      ) : null}
                    </div>

                    <div>
                      <CellLabel htmlFor={`${rowPrefix}-cost-type`}>Type de coût</CellLabel>
                      <NativeSelect
                        id={`${rowPrefix}-cost-type`}
                        size="sm"
                        className={CELL_SELECT_CLASS}
                        value={item.costType}
                        onChange={(event) =>
                          updateCostType(index, event.target.value as AssemblyCostType)
                        }
                      >
                        {COST_TYPE_OPTIONS.map((option) => (
                          <option key={option.value} value={option.value}>
                            {option.label}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>

                    <div>
                      <CellLabel htmlFor={`${rowPrefix}-unit`}>Unité</CellLabel>
                      <Input
                        id={`${rowPrefix}-unit`}
                        size="sm"
                        className={CELL_INPUT_CLASS}
                        value={item.unit}
                        onChange={(event) =>
                          updateItem(index, { unit: event.target.value })
                        }
                        placeholder="u"
                      />
                    </div>

                    <div>
                      <CellLabel htmlFor={`${rowPrefix}-quantity`}>Quantité par défaut</CellLabel>
                      <Input
                        id={`${rowPrefix}-quantity`}
                        size="sm"
                        className={CELL_NUMBER_CLASS}
                        type="number"
                        min={0}
                        step="any"
                        value={item.defaultQuantity}
                        onChange={(event) => {
                          const defaultQuantity = event.target.value;
                          // Hours copied from the article follow the quantity until they are typed.
                          updateItem(
                            index,
                            item.laborHoursPerUnit === null
                              ? { defaultQuantity }
                              : {
                                  defaultQuantity,
                                  laborHours: String(
                                    laborHoursForQuantity(item.laborHoursPerUnit, readLineQuantity({ defaultQuantity })).hours
                                  ),
                                }
                          );
                        }}
                      />
                    </div>

                    <div>
                      {item.productId ? (
                        <>
                          <CellLabel htmlFor={`${rowPrefix}-unit-cost`}>Prix de référence</CellLabel>
                          <output
                            id={`${rowPrefix}-unit-cost`}
                            aria-label={`Prix de référence de la ligne ${index + 1}`}
                            className={cn(
                              "flex h-9 items-center justify-end whitespace-nowrap rounded-control px-2 text-right text-sm tabular-nums ring-1 ring-inset ring-info-border lg:h-10 lg:rounded-none lg:ring-0",
                              FO_TINT_CLASS,
                              item.linkedArticle && !item.linkedArticle.has_reference_price && "text-warning"
                            )}
                          >
                            {item.linkedArticle && !item.linkedArticle.has_reference_price
                              ? "Sans prix"
                              : formatEUR(Math.round(readFiniteNumber(item.unitCostEuros, 0) * 100))}
                          </output>
                        </>
                      ) : (
                        <>
                          <CellLabel htmlFor={`${rowPrefix}-unit-cost`}>Prix de revient FO (€)</CellLabel>
                          <Input
                            id={`${rowPrefix}-unit-cost`}
                            size="sm"
                            className={cn(CELL_NUMBER_CLASS, FO_TINT_CLASS)}
                            type="number"
                            min={0}
                            step="0.01"
                            value={item.unitCostEuros}
                            onChange={(event) =>
                              updateItem(index, { unitCostEuros: event.target.value })
                            }
                          />
                        </>
                      )}
                    </div>

                    <div>
                      <CellLabel htmlFor={`${rowPrefix}-supply-type`}>Famille FO</CellLabel>
                      <NativeSelect
                        id={`${rowPrefix}-supply-type`}
                        size="sm"
                        className={cn(CELL_SELECT_CLASS, FO_TINT_CLASS)}
                        value={item.supplyTypeId}
                        onChange={(event) =>
                          updateItem(index, { supplyTypeId: event.target.value })
                        }
                      >
                        <option value="">Aucune famille</option>
                        {supplyTypes.map((type) => (
                          <option key={type.id} value={type.id}>
                            {type.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                    <div>
                      <CellLabel htmlFor={`${rowPrefix}-k-fo`}>Coefficient FO</CellLabel>
                      <Input
                        id={`${rowPrefix}-k-fo`}
                        size="sm"
                        className={cn(CELL_NUMBER_CLASS, FO_TINT_CLASS)}
                        type="number"
                        min={0}
                        step="any"
                        value={item.kFo}
                        onChange={(event) =>
                          updateItem(index, {
                            kFo: event.target.value,
                            sourceMetadata: { ...metadataRecord(item.sourceMetadata), k_fo_manual: event.target.value !== "" },
                          })
                        }
                      />
                    </div>

                    <div>
                      <CellLabel htmlFor={`${rowPrefix}-labor-hours`}>Temps MO (h)</CellLabel>
                      <Input
                        id={`${rowPrefix}-labor-hours`}
                        size="sm"
                        className={cn(CELL_NUMBER_CLASS, MO_TINT_CLASS)}
                        type="number"
                        min={0}
                        step="any"
                        value={item.laborHours}
                        onChange={(event) =>
                          updateItem(index, {
                            laborHours: event.target.value,
                            laborHoursPerUnit: null,
                            // Typed hours: the hours per unit they came from are no longer the line's.
                            sourceMetadata: withoutLineHoursPerUnit(item.sourceMetadata),
                          })
                        }
                      />
                    </div>

                    <div>
                      <CellLabel htmlFor={`${rowPrefix}-labor-role`}>Rôle de main-d’œuvre</CellLabel>
                      <NativeSelect
                        id={`${rowPrefix}-labor-role`}
                        size="sm"
                        className={cn(CELL_SELECT_CLASS, MO_TINT_CLASS)}
                        value={item.laborRoleId}
                        onChange={(event) =>
                          updateItem(index, { laborRoleId: event.target.value })
                        }
                      >
                        <option value="">Aucun rôle</option>
                        {laborRoles.map((role) => (
                          <option key={role.id} value={role.id}>
                            {role.name} — {formatHourlyRate(role.hourly_rate_cents)}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>

                    <div>
                      <CellLabel htmlFor={`${rowPrefix}-k-mo`}>Coefficient MO</CellLabel>
                      <Input
                        id={`${rowPrefix}-k-mo`}
                        size="sm"
                        className={cn(CELL_NUMBER_CLASS, MO_TINT_CLASS)}
                        type="number"
                        min={0}
                        step="any"
                        value={item.kMo}
                        onChange={(event) =>
                          updateItem(index, { kMo: event.target.value })
                        }
                      />
                    </div>

                    <div>
                      <span className="mb-1 block text-xs font-medium text-foreground-secondary lg:sr-only">
                        Coût direct de la ligne
                      </span>
                      <output className="flex h-9 items-center justify-end whitespace-nowrap rounded-control bg-surface-subtle px-2 text-right text-sm font-semibold tabular-nums text-foreground ring-1 ring-inset ring-border lg:h-10 lg:rounded-none lg:ring-0">
                        {formatEUR(computeDraftDirectCost(item, laborRoles))}
                      </output>
                    </div>
                    <Button
                      variant="danger"
                      className="h-9 px-2 text-xs lg:h-10 lg:rounded-none lg:border-0 lg:px-1"
                      onClick={() => removeItem(index)}
                      disabled={isSubmitting}
                      aria-label={`Retirer la ligne ${index + 1}`}
                    >
                      Retirer
                    </Button>
                  </section>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              leftIcon={<PlusIcon aria-hidden="true" />}
              onClick={addItem}
              disabled={isSubmitting || items.length >= MAX_ASSEMBLY_LINES}
            >
              Ajouter une ligne
            </Button>
            {isArticlesPickerOpen ? null : (
              <Button
                variant="outline"
                leftIcon={<PlusIcon aria-hidden="true" />}
                onClick={() => setIsArticlesPickerOpen(true)}
                disabled={isSubmitting || items.filter((item) => !isBlankItem(item)).length >= MAX_ASSEMBLY_LINES}
              >
                Ajouter plusieurs articles
              </Button>
            )}
          </div>

          {isArticlesPickerOpen ? (
            <AssemblyArticlesPicker
              room={MAX_ASSEMBLY_LINES - items.filter((item) => !isBlankItem(item)).length}
              disabled={isSubmitting}
              onAdd={addArticles}
              onClose={() => setIsArticlesPickerOpen(false)}
            />
          ) : null}

          <section className="rounded-control border border-border bg-surface-subtle p-4">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">
                  Sous-ouvrages
                </h3>
                <p className="mt-1 text-xs text-muted-foreground">
                  Références vivantes dans la bibliothèque d&apos;ouvrages, limitées à deux niveaux.
                </p>
              </div>
              <Button
                variant="outline"
                leftIcon={<PlusIcon aria-hidden="true" />}
                onClick={addMember}
                disabled={isSubmitting || members.length >= 20}
              >
                Ajouter un sous-ouvrage
              </Button>
            </div>

            {members.length === 0 ? (
              <p className="rounded-control border border-dashed border-border-strong bg-surface px-4 py-4 text-sm text-muted-foreground">
                Aucun sous-ouvrage. Vous pouvez composer cet ouvrage à partir
                d&apos;ouvrages existants de la bibliothèque.
              </p>
            ) : (
              <div className="grid gap-2">
                {members.map((member, index) => {
                  const storedChild = initialValue?.members?.find(
                    (candidate) =>
                      candidate.child_assembly_id === member.childAssemblyId
                  )?.child_assembly;
                  const hasStoredChoice =
                    storedChild &&
                    !availableAssemblies.some(
                      (candidate) => candidate.id === storedChild.id
                    );
                  const metrics = assemblyMetricsById.get(
                    member.childAssemblyId
                  );
                  const memberCost = Math.round(
                    Math.max(readFiniteNumber(member.quantity, 0), 0) *
                      (metrics?.directCostCents ?? 0)
                  );

                  return (
                    <div
                      key={member.key}
                      className="grid gap-2 rounded-control border border-border bg-surface p-4 md:grid-cols-[minmax(240px,1fr)_120px_140px_auto] md:items-end"
                    >
                      <div className="grid gap-2">
                        <FieldLabel htmlFor={`assembly-member-${index}`}>
                          Ouvrage réutilisable
                        </FieldLabel>
                        <NativeSelect
                          id={`assembly-member-${index}`}
                          value={member.childAssemblyId}
                          onChange={(event) =>
                            updateMember(index, {
                              childAssemblyId: event.target.value,
                            })
                          }
                          required
                        >
                          <option value="">Sélectionner un ouvrage</option>
                          {hasStoredChoice ? (
                            <option value={storedChild.id}>
                              {storedChild.name}
                            </option>
                          ) : null}
                          {availableAssemblies
                            .filter(
                              (candidate) => candidate.id !== initialValue?.id
                            )
                            .map((candidate) => (
                              <option
                                key={candidate.id}
                                value={candidate.id}
                                disabled={members.some(
                                  (selected, selectedIndex) =>
                                    selectedIndex !== index &&
                                    selected.childAssemblyId === candidate.id
                                )}
                              >
                                {candidate.referenceCode
                                  ? `${candidate.referenceCode} — ${candidate.name}`
                                  : candidate.name}
                              </option>
                            ))}
                        </NativeSelect>
                      </div>
                      <div className="grid gap-2">
                        <FieldLabel htmlFor={`assembly-member-quantity-${index}`}>
                          Quantité
                        </FieldLabel>
                        <Input
                          id={`assembly-member-quantity-${index}`}
                          className="text-right tabular-nums"
                          type="number"
                          min={0}
                          step="0.001"
                          value={member.quantity}
                          onChange={(event) =>
                            updateMember(index, {
                              quantity: event.target.value,
                            })
                          }
                          required
                        />
                      </div>
                      <div className="grid gap-2">
                        <span className="text-sm font-medium">Coût intégré</span>
                        <output className="flex h-(--density-input-h) items-center justify-end rounded-control bg-surface-subtle px-4 font-semibold tabular-nums text-foreground ring-1 ring-inset ring-border">
                          {formatEUR(memberCost)}
                        </output>
                      </div>
                      <Button
                        variant="danger"
                        size="lg"
                        onClick={() => removeMember(index)}
                        disabled={isSubmitting}
                        aria-label={`Retirer le sous-ouvrage ${index + 1}`}
                      >
                        Retirer
                      </Button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {validationError || error ? <Alert variant="danger">{validationError ?? error}</Alert> : null}
        </form>

        <DialogFooter className="mt-0 shrink-0 border-t border-border px-card py-section-y">
          <Button variant="outline" size="lg" onClick={onClose} disabled={isSubmitting}>
            Annuler
          </Button>
          <Button type="submit" form="assembly-editor-form" size="lg" loading={isSubmitting}>
            Enregistrer
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
