"use client";

import { useEffect, useMemo, useState } from "react";

import { fetchApi } from "@/components/catalogue/api";
import type { CatalogueItem } from "@/components/catalogue/types";
import { searchArticleSheet, articleSheetCandidate } from "./article-sheet-search";
import { LoadingState } from "@/components/layout/loading-state";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import type { CataloguePriceSuggestion } from "@/lib/estimates/catalogue-suggestions";
import { supplierOfferZeroPriceLabel } from "@/lib/estimates/supplier-offer-price";
import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";
import { ReferencePriceWarning } from "./editor/ReferenceQuantity";
import { URL_SEARCH_MAX_LENGTH } from "@/lib/http/search-limits";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { cutToCodeUnits } from "@/lib/text-cut";
import { formatCurrency } from "@/lib/money";
import type { SupportedEstimateCurrency } from "@/lib/money";
import { displayUnit } from "@/lib/units/display";

type EstimateArticleSheetMode = "view" | "associate";

type EstimateArticleSheetProps = {
  isOpen: boolean;
  mode: EstimateArticleSheetMode;
  versionId: string;
  lineTitle: string;
  /** Unit of the line: a converted offer shows (and gives) its price in it (2.9). */
  lineUnit?: string | null;
  lineQuantity?: number | null;
  /** Lot 2, sous-lot 2.6 (revue, F26-26) : refus nommé d'un article proposé (v3 : offre dans une autre unité). */
  suggestionRefusal?: (suggestion: CataloguePriceSuggestion) => string | null;
  productId: string | null;
  supplyTypeById: ReadonlyMap<string, { name: string }>;
  currency: SupportedEstimateCurrency;
  isReadOnly: boolean;
  onClose: () => void;
  onAssociate: (suggestion: CataloguePriceSuggestion) => void;
  onDetach: () => void;
};

type CatalogueListResponse = {
  items: CatalogueItem[];
};

function optionalText(value: unknown) {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

function ProductDetails({ product, familyName }: { product: CatalogueItem; familyName?: string }) {
  const details = [
    ["Référence", optionalText(product.reference)],
    ["Unité", optionalText(product.unit)],
    ["Famille", optionalText(familyName)],
    ["Type", optionalText(product.product_type)],
    ["Matière", optionalText(product.material)],
    ["Nuance", optionalText(product.grade)],
    ["Dimensions", optionalText(product.dimensions)],
    ["Norme", optionalText(product.standard)],
  ].filter((entry): entry is [string, string] => entry[1] !== null);

  return (
    <div className="space-y-4 px-4 pb-6">
      <div className="rounded-control border border-border bg-surface-subtle p-4">
        <p className="font-medium text-foreground">{product.designation}</p>
        <p className="mt-1 text-sm text-muted-foreground">
          Prix de référence : {formatCurrency(product.unit_price_cents ?? 0, "EUR")}
        </p>
        {product.is_active === false ? (
          <p className="mt-2 text-sm font-medium text-warning">Article archivé</p>
        ) : null}
      </div>
      <dl className="grid grid-cols-[7rem_1fr] gap-x-4 gap-y-4 text-sm">
        {details.map(([label, value]) => (
          <div className="contents" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-medium text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function EstimateArticleSheet({
  isOpen,
  mode,
  versionId,
  lineTitle,
  lineUnit = null,
  lineQuantity,
  suggestionRefusal,
  productId,
  supplyTypeById,
  currency,
  isReadOnly,
  onClose,
  onAssociate,
  onDetach,
}: EstimateArticleSheetProps) {
  const initialQuery = cutToCodeUnits(lineTitle, URL_SEARCH_MAX_LENGTH);
  const [query, setQuery] = useState(initialQuery);
  const [suggestions, setSuggestions] = useState<CataloguePriceSuggestion[]>([]);
  const [product, setProduct] = useState<CatalogueItem | null>(null);
  const familyName = typeof product?.supply_type_id === "string"
    ? supplyTypeById.get(product.supply_type_id)?.name
    : undefined;
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setQuery(initialQuery);
    setSuggestions([]);
    setProduct(null);
    setError(null);
  }, [isOpen, initialQuery, mode, productId]);

  useEffect(() => {
    if (!isOpen || mode !== "view" || !productId) return;
    const abortController = new AbortController();
    setIsLoading(true);
    setError(null);

    void fetchApi<CatalogueListResponse>(
      `/api/catalogue?id=${encodeURIComponent(productId)}&include_inactive=true&limit=1`,
      { signal: abortController.signal },
    )
      .then((data) => {
        if (abortController.signal.aborted) return;
        const nextProduct = data.items[0] ?? null;
        setProduct(nextProduct);
        if (!nextProduct) setError("Article introuvable ou inaccessible.");
      })
      .catch((loadError) => {
        if (abortController.signal.aborted) return;
        setError(userErrorMessage(loadError, "Impossible de charger la fiche article."));
      })
      .finally(() => {
        if (!abortController.signal.aborted) setIsLoading(false);
      });

    return () => abortController.abort();
  }, [isOpen, mode, productId]);

  useEffect(() => {
    const trimmedQuery = query.trim();
    if (!isOpen || mode !== "associate" || trimmedQuery.length < 2) {
      setSuggestions([]);
      return;
    }

    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      setIsLoading(true);
      setError(null);
      void searchArticleSheet(versionId, trimmedQuery, abortController.signal)
        .then((data) => {
          if (!abortController.signal.aborted) setSuggestions(data);
        })
        .catch((loadError) => {
          if (abortController.signal.aborted) return;
          setError(userErrorMessage(loadError, "Impossible de rechercher les articles."));
        })
        .finally(() => {
          if (!abortController.signal.aborted) setIsLoading(false);
        });
    }, 250);

    return () => {
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [isOpen, mode, query, versionId]);

  const title = mode === "view" ? "Fiche article" : "Associer ou remplacer l'article";
  const description = useMemo(
    () =>
      mode === "view"
        ? `Article associé à la ligne « ${lineTitle} ».`
        : "La désignation et le prix sont copiés sur la ligne ; ils ne suivront pas le catalogue.",
    [lineTitle, mode],
  );

  return (
    <Sheet open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        side="right"
        className="bg-surface data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      >
        <SheetHeader className="border-b border-border pr-12">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>

        {mode === "view" ? (
          <>
            {isLoading ? <LoadingState className="justify-start px-4 py-0" /> : null}
            {error ? <Alert variant="danger" className="mx-4 w-auto">{error}</Alert> : null}
            {product ? <ProductDetails product={product} familyName={familyName} /> : null}
            {!isReadOnly && productId ? (
              <div className="mt-auto border-t border-border p-4">
                <Button variant="danger" onClick={onDetach}>
                  Dissocier l&apos;article de la ligne
                </Button>
              </div>
            ) : null}
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-4 px-4 pb-6">
            <div className="grid gap-2">
              <FieldLabel htmlFor="estimate-article-sheet-search">
                Rechercher dans le catalogue
              </FieldLabel>
              <Input
                id="estimate-article-sheet-search"
                type="search"
                maxLength={URL_SEARCH_MAX_LENGTH}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Désignation ou référence"
              />
            </div>
            {isLoading ? <LoadingState label="Recherche…" className="justify-start py-0" /> : null}
            {error ? <Alert variant="danger">{error}</Alert> : null}
            {!isLoading && !error && query.trim().length >= 2 && suggestions.length === 0 ? (
              <p className="text-sm text-muted-foreground">Aucun article trouvé.</p>
            ) : null}
            {suggestions.length > 0 ? (
              <div className="min-h-0 overflow-y-auto rounded-control border border-border">
                {suggestions.map((suggestion) => {
                  const candidate = articleSheetCandidate(suggestion);
                  const linePrice = alternativePriceForLineUnit(suggestion, lineUnit);
                  const refusal = suggestionRefusal?.(suggestion) ?? null;
                  return (
                    <button
                      type="button"
                      key={suggestion.product_id}
                      className="flex w-full items-start justify-between gap-4 border-b border-border-subtle p-4 text-left outline-none last:border-b-0 hover:bg-surface-subtle focus-visible:bg-surface-subtle focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary disabled:cursor-not-allowed disabled:opacity-60"
                      disabled={refusal !== null}
                      onClick={() => onAssociate(suggestion)}
                    >
                      <span className="min-w-0">
                        <span className="block truncate font-medium text-foreground">
                          {candidate.article}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {candidate.reference ?? "Sans référence"}
                          {candidate.fournisseur ? ` - ${candidate.fournisseur}` : ""}
                        </span>
                        {candidate.brouillon ? (
                          <Badge variant="warning" size="sm" className="mt-1">
                            Brouillon
                          </Badge>
                        ) : null}
                        {refusal ? <span className="block text-xs font-medium text-danger">{refusal}</span> : null}
                        {!refusal && <ReferencePriceWarning suggestion={suggestion} quantity={lineQuantity} unit={lineUnit} />}
                      </span>
                      <span className="shrink-0 font-medium tabular-nums text-foreground">
                        {supplierOfferZeroPriceLabel(suggestion.zero_price_kind) ?? (
                          <>
                            {formatCurrency(linePrice.priceCents, currency)}
                            {/* 2.9: the unit of the price (per metre, or per bar for a line in bars). */}
                            {linePrice.unit ? ` / ${displayUnit(linePrice.unit)}` : null}
                          </>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
