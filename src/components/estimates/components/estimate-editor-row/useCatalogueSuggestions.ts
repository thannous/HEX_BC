"use client";

import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";
import { catalogueSelectionOptions } from "@/lib/estimates/reference-quantity";
import { articleFoTypeId, selectedFoPriceOrigin } from "@/lib/estimates/fo-price-origin";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
} from "react";

import {
  CATALOGUE_SUGGESTIONS_DEBOUNCE_MS,
  type CataloguePriceSuggestion,
  type EstimateItem,
  type ItemPatch,
  type SupplierAlternative,
  fetchCatalogueSuggestions,
} from "@/components/estimates/components/estimate-editor-row/shared";
import { type SpreadsheetEditorProps } from "@/hooks/useSpreadsheetNavigation";
import { useEstimateV3IsActive } from "@/components/estimates/v3/V3LineCells";
import { areSupplierUnitsCompatible } from "@/lib/estimates/supplier-offer-eligibility";
import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";

type UseCatalogueSuggestionsOptions = {
  supplyTypes: Iterable<{ id: string; code?: string | null; name: string }>;
  versionId: string;
  item: EstimateItem;
  titleValue?: string;
  hasTitleDraft?: boolean;
  onClearTitleDraft?: () => void;
  onFlushDraftSave?: () => void;
  isReadOnly: boolean;
  titleEditorProps: SpreadsheetEditorProps<HTMLInputElement>;
  onPatchItem: (
    itemId: string,
    patch: ItemPatch,
    options?: { persist?: boolean }
  ) => void;
};

export function useCatalogueSuggestions({
  supplyTypes,
  versionId,
  item,
  titleValue,
  hasTitleDraft = false,
  onClearTitleDraft,
  onFlushDraftSave,
  isReadOnly,
  titleEditorProps,
  onPatchItem,
}: UseCatalogueSuggestionsOptions) {
  const isV3 = useEstimateV3IsActive();
  const effectiveTitle = titleValue ?? item.title;
  const [isTitleFocused, setIsTitleFocused] = useState(false);
  const [catalogueSuggestions, setCatalogueSuggestions] = useState<
    CataloguePriceSuggestion[]
  >([]);
  const [isCatalogueLoading, setIsCatalogueLoading] = useState(false);
  const [catalogueError, setCatalogueError] = useState<string | null>(null);
  const [activeCatalogueSuggestionIndex, setActiveCatalogueSuggestionIndex] =
    useState(0);
  const catalogueBlurTimeoutRef = useRef<number | null>(null);
  const catalogueAbortRef = useRef<AbortController | null>(null);
  const catalogueListboxId = `estimate-catalogue-suggestions-${item.id}`;

  const clearCatalogueBlurTimeout = useCallback(() => {
    if (catalogueBlurTimeoutRef.current === null) {
      return;
    }

    window.clearTimeout(catalogueBlurTimeoutRef.current);
    catalogueBlurTimeoutRef.current = null;
  }, []);

  useEffect(() => {
    if (item.item_type !== "line") {
      setCatalogueSuggestions([]);
      setCatalogueError(null);
      setIsCatalogueLoading(false);
      return;
    }

    if (!versionId || !isTitleFocused || isReadOnly) {
      setIsCatalogueLoading(false);
      setCatalogueError(null);
      if (!isTitleFocused) {
        setCatalogueSuggestions([]);
      }
      return;
    }

    const normalizedQuery = effectiveTitle.trim();
    if (normalizedQuery.length < 2) {
      setCatalogueSuggestions([]);
      setCatalogueError(null);
      setIsCatalogueLoading(false);
      return;
    }

    const timeoutId = window.setTimeout(() => {
      if (catalogueAbortRef.current) {
        catalogueAbortRef.current.abort();
      }

      const abortController = new AbortController();
      catalogueAbortRef.current = abortController;
      setIsCatalogueLoading(true);
      setCatalogueError(null);

      void fetchCatalogueSuggestions(
        versionId,
        normalizedQuery,
        abortController.signal
      )
        .then((suggestions) => {
          setCatalogueSuggestions(suggestions);
          setActiveCatalogueSuggestionIndex(0);
        })
        .catch((error: unknown) => {
          if (abortController.signal.aborted) {
            return;
          }

          setCatalogueSuggestions([]);
          setCatalogueError(
            error instanceof Error
              ? error.message
              : "Impossible de charger les suggestions catalogue."
          );
        })
        .finally(() => {
          if (!abortController.signal.aborted) {
            setIsCatalogueLoading(false);
          }
        });
    }, CATALOGUE_SUGGESTIONS_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timeoutId);
      if (catalogueAbortRef.current) {
        catalogueAbortRef.current.abort();
      }
    };
  }, [effectiveTitle, isReadOnly, isTitleFocused, item.item_type, versionId]);

  useEffect(() => {
    setActiveCatalogueSuggestionIndex((previous) => {
      if (catalogueSuggestions.length === 0) {
        return 0;
      }

      return Math.min(previous, catalogueSuggestions.length - 1);
    });
  }, [catalogueSuggestions.length]);

  useEffect(() => {
    return () => {
      clearCatalogueBlurTimeout();
      if (catalogueAbortRef.current) {
        catalogueAbortRef.current.abort();
      }
    };
  }, [clearCatalogueBlurTimeout]);

  const showCatalogueSuggestions =
    item.item_type === "line" &&
    isTitleFocused &&
    (catalogueSuggestions.length > 0 ||
      isCatalogueLoading ||
      Boolean(catalogueError));

  const lineUnit = estimateLineUnit(item, isV3 ? 3 : 1);
  const applyCatalogueSuggestion = useCallback(
    (suggestion: CataloguePriceSuggestion, alternative?: SupplierAlternative) => {
      if (isReadOnly || item.item_type !== "line") {
        return;
      }

      const selectedSupplierPriceId =
        alternative?.supplier_price_id ?? suggestion.supplier_price_id;
      const selectedDescription = suggestion.product_designation.trim();
      // The line unit lives in `description` (v1) or in the referential `unit_code` (v3, sub-lot
      // 2.6, F26-10). Keep it; on v1 fill it from the chosen offer only when the line has none
      // (sub-lot 2.2: the designation was written there before), and never price a line with an
      // offer in another unit. A v3 line unit is never replaced by a suggestion.
      // 2.9: a converted offer prices a line in metres per metre, a line in bars per bar.
      const linePrice = alternativePriceForLineUnit(alternative ?? suggestion, lineUnit);
      const suggestedUnit = linePrice.unit?.trim() ?? "";
      // On a v3 line every suggested price is judged in unit_code, a product reference price without
      // any offer as well (F26-26, Codex review of PR #44). v1 judge an offer only: their unit is
      // free text in `description`, which may still hold a designation (sub-lot 2.2).
      if ((isV3 || selectedSupplierPriceId) && !areSupplierUnitsCompatible(lineUnit, suggestedUnit)) {
        setCatalogueError(`Unité différente du devis : offre en ${suggestedUnit}, ligne en ${lineUnit?.trim()}.`);
        return;
      }
      // An article without a family leaves the line its own: a null here would erase it.
      const familyId = isV3
        ? articleFoTypeId({ supply_type_id: suggestion.product_supply_type_id, product_type: suggestion.product_type }, supplyTypes)
        : null;
      const patch: ItemPatch = {
        ...(isV3 ? {
          ...(familyId ? { supply_type_id: familyId } : {}),
          fo_price_origin: selectedFoPriceOrigin({ ...suggestion, ...alternative }),
        } : {}),
        product_id: suggestion.product_id,
        title: selectedDescription,
        ...(!isV3 && !item.description?.trim() && suggestedUnit ? { description: suggestedUnit } : {}),
        unit_price_ht_cents: linePrice.priceCents,
        selected_supplier_price_id: selectedSupplierPriceId,
      };

      onClearTitleDraft?.();
      onPatchItem(item.id, patch, selectedSupplierPriceId ? { persist: true } : catalogueSelectionOptions(suggestion));
      setIsTitleFocused(false);
    },
    [supplyTypes, isReadOnly, isV3, item.description, item.id, item.item_type, lineUnit, onClearTitleDraft, onPatchItem]
  );

  const handleLineTitleFocus = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      clearCatalogueBlurTimeout();
      setIsTitleFocused(true);
      titleEditorProps.onFocus(event);
    },
    [clearCatalogueBlurTimeout, titleEditorProps]
  );

  const handleLineTitleBlur = useCallback(
    (event: FocusEvent<HTMLInputElement>) => {
      titleEditorProps.onBlur(event);
      clearCatalogueBlurTimeout();
      catalogueBlurTimeoutRef.current = window.setTimeout(() => {
        setIsTitleFocused(false);
      }, 120);

      const raw = (event.currentTarget ?? event.target)?.value ?? "";
      const nextTitle = raw.trim() || "Nouvelle ligne";
      onClearTitleDraft?.();
      if (nextTitle !== item.title || hasTitleDraft) {
        onPatchItem(item.id, { title: nextTitle }, { persist: true });
      }
    },
    [clearCatalogueBlurTimeout, hasTitleDraft, item.id, item.title, onClearTitleDraft, onPatchItem, titleEditorProps]
  );

  const handleLineTitleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLInputElement>) => {
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "s"
      ) {
        const raw = event.currentTarget?.value;
        if (typeof raw === "string") {
          const nextTitle = raw.trim() || "Nouvelle ligne";
          onClearTitleDraft?.();
          if (nextTitle !== item.title || hasTitleDraft) {
            onPatchItem(item.id, { title: nextTitle }, { persist: true });
            if (onFlushDraftSave) {
              event.preventDefault();
              event.stopPropagation();
              onFlushDraftSave();
            }
          }
        }
        return;
      }

      if (showCatalogueSuggestions && catalogueSuggestions.length > 0) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          setActiveCatalogueSuggestionIndex((previous) =>
            Math.min(previous + 1, catalogueSuggestions.length - 1)
          );
          return;
        }

        if (event.key === "ArrowUp") {
          event.preventDefault();
          setActiveCatalogueSuggestionIndex((previous) =>
            Math.max(previous - 1, 0)
          );
          return;
        }

        // ⌘/Ctrl+Entrée adds a line (editor shortcut): it never applies a suggestion.
        if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
          const activeSuggestion =
            catalogueSuggestions[activeCatalogueSuggestionIndex];
          if (activeSuggestion) {
            event.preventDefault();
            applyCatalogueSuggestion(activeSuggestion);
            return;
          }
        }
      }

      if (event.key === "Escape" && showCatalogueSuggestions) {
        event.preventDefault();
        setIsTitleFocused(false);
        return;
      }

      titleEditorProps.onKeyDown(event);
    },
    [
      activeCatalogueSuggestionIndex,
      applyCatalogueSuggestion,
      catalogueSuggestions,
      hasTitleDraft,
      item.id,
      item.title,
      onClearTitleDraft,
      onFlushDraftSave,
      onPatchItem,
      showCatalogueSuggestions,
      titleEditorProps,
    ]
  );

  return {
    catalogueSuggestions,
    isCatalogueLoading,
    catalogueError,
    activeCatalogueSuggestionIndex,
    catalogueListboxId,
    showCatalogueSuggestions,
    applyCatalogueSuggestion,
    clearCatalogueBlurTimeout,
    handleLineTitleFocus,
    handleLineTitleBlur,
    handleLineTitleKeyDown,
  };
}
