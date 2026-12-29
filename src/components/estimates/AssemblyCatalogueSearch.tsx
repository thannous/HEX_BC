"use client";

import { useEffect, useState } from "react";

import { fetchApi } from "@/components/catalogue/api";
import type { CatalogueItem } from "@/components/catalogue/types";
import { MAX_ASSEMBLY_LINES, toLinkedArticle } from "@/components/estimates/assembly-editor-draft";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { URL_SEARCH_MAX_LENGTH } from "@/lib/http/search-limits";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { formatEUR } from "@/lib/money";
import { pluralCount } from "@/lib/text/plural";
import { cn } from "@/lib/utils";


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
    .join(" - ");
  const price =
    typeof item.unit_price_cents === "number"
      ? formatEUR(item.unit_price_cents)
      : null;
  return [details, price].filter(Boolean).join(" - ");
}

export function toCatalogueRecoveryQuery(title: string) {
  return title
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
  // The designation is editable text. Skip an oversized lookup while preserving the full line.
  const canSearch = searchEnabled && isFocused && normalizedQuery.length >= 2 && normalizedQuery.length <= URL_SEARCH_MAX_LENGTH;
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
          setSearchError(userErrorMessage(error, "Impossible de rechercher dans le catalogue."));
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

/**
 * « Ajouter plusieurs articles » (kits, lot B): searches the company's validated articles, as the line search does,
 * and adds the articles ticked as linked lines at once. The ticks are kept from one search to the next.
 */
export function AssemblyArticlesPicker({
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
          setSearchError(userErrorMessage(error, "Impossible de rechercher dans le catalogue."));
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
      className="grid gap-4 rounded-control border border-border bg-surface-subtle p-4"
    >
      <h3 id="assembly-articles-picker-title" className="text-sm font-semibold text-foreground">
        Ajouter plusieurs articles
      </h3>
      <div className="grid gap-2">
        <FieldLabel htmlFor="assembly-articles-picker-search">Rechercher des articles du catalogue</FieldLabel>
        <Input
          id="assembly-articles-picker-search"
          maxLength={URL_SEARCH_MAX_LENGTH}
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
              : "Seuls les articles validés de l'entreprise sont proposés."}
      </p>
      {visibleResults.length > 0 ? (
        <ul className="grid max-h-72 gap-1 overflow-y-auto rounded-control border border-border bg-surface p-2">
          {visibleResults.map((article) => {
            const linked = toLinkedArticle(article);
            const label = linked.reference ? `${article.designation} (${linked.reference})` : article.designation;
            return (
              <li key={article.id}>
                <label className="flex items-center gap-4 rounded-control px-2 py-1 text-sm hover:bg-surface-subtle">
                  <input
                    type="checkbox"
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
          {`${MAX_ASSEMBLY_LINES} lignes au plus par ouvrage : ${pluralCount(room, "place restante", "places restantes")}.`}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={disabled || chosen.size === 0 || tooMany}
          onClick={() => onAdd(Array.from(chosen.values()))}
        >
          {`Ajouter ${pluralCount(chosen.size, "article", "articles")}`}
        </Button>
        <Button variant="ghost" size="sm" disabled={disabled} onClick={onClose}>
          Fermer
        </Button>
      </div>
    </section>
  );
}
