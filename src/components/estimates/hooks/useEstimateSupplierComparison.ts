"use client";

import { compareOffersForLine, comparisonLineTotal, comparisonLineUnit } from "../supplier-comparison-amounts";
import { selectedFoPriceOrigin } from "@/lib/estimates/fo-price-origin";

import { GridOfferCacheContext } from "../editor/selected-grid-offer";
import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { SupplierComparisonAlternative } from "@/components/estimates/SupplierComparisonPanel";
import { useEstimateV3IsActive } from "@/components/estimates/v3/V3LineCells";
import type { Database } from "@/types/database";
import { supplierOfferIneligibility } from "@/lib/estimates/supplier-offer-eligibility";
import { alternativePriceForLineUnit } from "@/lib/estimates/supplier-offer-purchase-unit";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

type SupplierComparisonContextMenuState = {
  itemId: string;
  x: number;
  y: number;
};

type SupplierComparisonPatch = {
  /** v1 only: the unit of a v3 line is its referential unit_code (sub-lot 2.6, F26-20). */
  description?: string | null;
  unit_price_ht_cents: number;
  selected_supplier_price_id: string | null;
  fo_price_origin?: EstimateItem["fo_price_origin"];
};

export type SupplierComparisonResult = {
  item_id: string;
  quantity?: number;
  unit_price_ht_cents?: number | null;
  versionUpdatedAt?: string;
  unit?: string | null;
  stale_price_days?: number | null;
  best_supplier_price_id: string | null;
  selected_supplier_price_id: string | null;
  alternatives: SupplierComparisonAlternative[];
};

type UseEstimateSupplierComparisonParams = {
  versionId: string;
  /** Devise du devis : un prix libelle dans une autre devise n est pas injectable. */
  estimateCurrency: string;
  itemById: Map<string, EstimateItem>;
  isReadOnly: boolean;
  fetchSupplierComparison: (
    versionId: string,
    itemId: string,
    signal: AbortSignal
  ) => Promise<SupplierComparisonResult>;
  onPatchItemWithSuggestionTracking: (
    itemId: string,
    patch: SupplierComparisonPatch,
    options?: { persist?: boolean }
  ) => void;
};

export function useEstimateSupplierComparison({
  versionId,
  estimateCurrency,
  itemById,
  isReadOnly,
  fetchSupplierComparison,
  onPatchItemWithSuggestionTracking,
}: UseEstimateSupplierComparisonParams) {
  const [supplierComparisonMenu, setSupplierComparisonMenu] =
    useState<SupplierComparisonContextMenuState | null>(null);
  const [supplierComparisonPanelItemId, setSupplierComparisonPanelItemId] =
    useState<string | null>(null);
  const [supplierComparisonByItemId, setSupplierComparisonByItemId] = useState<
    Record<string, SupplierComparisonResult>
  >({});
  const toolCache = useContext(GridOfferCacheContext);
  useLayoutEffect(() => {
    if (!toolCache) return;
    toolCache.current = supplierComparisonByItemId;
    return () => { toolCache.current = {}; };
  }, [toolCache, supplierComparisonByItemId]);
  const [isSupplierComparisonLoading, setIsSupplierComparisonLoading] = useState(false);
  const [supplierComparisonError, setSupplierComparisonError] = useState<string | null>(
    null
  );
  const supplierComparisonAbortRef = useRef<AbortController | null>(null);
  const itemByIdRef = useRef(itemById);
  itemByIdRef.current = itemById;
  useLayoutEffect(() => {
    itemByIdRef.current = itemById;
  }, [itemById]);

  const closeSupplierComparisonContextMenu = useCallback(() => {
    setSupplierComparisonMenu(null);
  }, []);

  const loadSupplierComparison = useCallback(
    async (itemId: string) => {
      if (!versionId) {
        setSupplierComparisonError("Version de devis invalide.");
        return;
      }

      if (supplierComparisonAbortRef.current) {
        supplierComparisonAbortRef.current.abort();
      }

      const abortController = new AbortController();
      supplierComparisonAbortRef.current = abortController;

      setIsSupplierComparisonLoading(true);
      setSupplierComparisonError(null);

      try {
        const comparison = await fetchSupplierComparison(
          versionId,
          itemId,
          abortController.signal
        );

        if (abortController.signal.aborted) return;

        setSupplierComparisonByItemId((prev) => ({
          ...prev,
          [itemId]: comparison,
        }));
      } catch (error) {
        if (abortController.signal.aborted) return;

        setSupplierComparisonError(
          error instanceof Error
            ? error.message
            : "Impossible de charger la comparaison fournisseurs."
        );
      } finally {
        if (!abortController.signal.aborted) {
          setIsSupplierComparisonLoading(false);
        }
      }
    },
    [fetchSupplierComparison, versionId]
  );

  const openSupplierComparisonPanel = useCallback(
    (itemId: string) => {
      const item = itemByIdRef.current.get(itemId);
      if (!item || item.item_type !== "line") return;

      setSupplierComparisonPanelItemId(itemId);
      setSupplierComparisonError(null);
      void loadSupplierComparison(itemId);
    },
    [loadSupplierComparison]
  );

  const handleOpenSupplierComparisonContextMenu = useCallback(
    (itemId: string, position: { x: number; y: number }) => {
      const item = itemByIdRef.current.get(itemId);
      if (!item || item.item_type !== "line") return;

      const menuWidth = 240;
      const menuHeight = 288;
      const x = Math.max(8, Math.min(position.x, window.innerWidth - menuWidth - 8));
      const y = Math.max(8, Math.min(position.y, window.innerHeight - menuHeight - 8));

      setSupplierComparisonMenu({
        itemId,
        x,
        y,
      });
    },
    []
  );

  const handleCloseSupplierComparisonPanel = useCallback(() => {
    setSupplierComparisonPanelItemId(null);
    setSupplierComparisonError(null);
    setIsSupplierComparisonLoading(false);
    if (supplierComparisonAbortRef.current) {
      supplierComparisonAbortRef.current.abort();
      supplierComparisonAbortRef.current = null;
    }
  }, []);

  const activeSupplierComparisonItem = useMemo(() => {
    if (!supplierComparisonPanelItemId) return null;
    const item = itemById.get(supplierComparisonPanelItemId);
    return item && item.item_type === "line" ? item : null;
  }, [itemById, supplierComparisonPanelItemId]);
  // Lot 2, sub-lot 2.6 (F26-20): the unit of a v3 line is its referential unit_code, never description
  // (empty on a v3 line); v1 keeps description. Every offer is judged and priced in that unit.
  const isV3 = useEstimateV3IsActive();
  const bestSupplierPriceIdByItemId = useMemo(() => {
    const ids: Record<string, string> = {};
    for (const comparison of Object.values(supplierComparisonByItemId)) {
      const item = itemById.get(comparison.item_id);
      if (!item) continue;
      const { cheapest } = compareOffersForLine(comparison.alternatives, {
        currency: estimateCurrency, quantity: item.quantity, unit: comparisonLineUnit(item, isV3), isV3,
      });
      if (!cheapest) continue;
      // No offer retained yet: any applicable offer is worth signalling. Otherwise it must cost less than the retained one.
      const retained = item.selected_supplier_price_id && item.quantity != null && item.unit_price_ht_cents != null
        ? comparisonLineTotal(item.unit_price_ht_cents, item.quantity, isV3) : null;
      if (retained === null || (cheapest.totalCents != null && cheapest.totalCents < retained)) {
        ids[item.id] = cheapest.offer.supplier_price_id;
      }
    }
    return ids;
  }, [estimateCurrency, isV3, itemById, supplierComparisonByItemId]);
  const activeSupplierComparisonUnit = activeSupplierComparisonItem
    ? comparisonLineUnit(activeSupplierComparisonItem, isV3)
    : null;

  const activeSupplierComparison = useMemo(() => {
    if (!supplierComparisonPanelItemId) return null;
    return supplierComparisonByItemId[supplierComparisonPanelItemId] ?? null;
  }, [supplierComparisonByItemId, supplierComparisonPanelItemId]);

  const handleSelectSupplierComparisonAlternative = useCallback(
    (alternative: SupplierComparisonAlternative) => {
      if (isReadOnly || !activeSupplierComparisonItem) return;
      // Filet de securite : le panneau desactive deja ces options, mais injecter
      // un montant en devise etrangere le ferait passer pour un montant dans la
      // devise du devis — erreur monetaire silencieuse. Meme predicat que la
      // preselection automatique.
      if (supplierOfferIneligibility(alternative, {
        currency: estimateCurrency,
        quantity: activeSupplierComparisonItem.quantity,
        unit: activeSupplierComparisonUnit,
      })) {
        return;
      }

      // 2.9: a converted offer serves the line in the unit it is written in: per metre through the
      // conversion, per bar for a line already in bars; the line never takes the other unit by surprise.
      const linePrice = alternativePriceForLineUnit(alternative, activeSupplierComparisonUnit);
      const selectedUnit = linePrice.unit?.trim() || activeSupplierComparisonUnit;
      onPatchItemWithSuggestionTracking(
        activeSupplierComparisonItem.id,
        {
          // A v3 line keeps its unit_code; only its PR FO and the offer change.
          ...(isV3 ? { fo_price_origin: selectedFoPriceOrigin({ product_id: "", supplier_price_id: alternative.supplier_price_id, transport_mode: alternative.transport_mode }) } : { description: selectedUnit || null }),
          unit_price_ht_cents: linePrice.priceCents,
          selected_supplier_price_id: alternative.supplier_price_id,
        },
        { persist: true }
      );
      setSupplierComparisonPanelItemId(null);
    },
    [
      activeSupplierComparisonItem,
      activeSupplierComparisonUnit,
      estimateCurrency,
      isReadOnly,
      isV3,
      onPatchItemWithSuggestionTracking,
    ]
  );

  useEffect(() => {
    return () => {
      if (supplierComparisonAbortRef.current) {
        supplierComparisonAbortRef.current.abort();
      }
    };
  }, []);

  useEffect(() => {
    if (!supplierComparisonMenu) return;

    const closeMenu = () => setSupplierComparisonMenu(null);
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest(".estimate-supplier-comparison-context-menu")
      ) {
        return;
      }
      closeMenu();
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closeMenu();
    };

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("resize", closeMenu);
    window.addEventListener("scroll", closeMenu, { capture: true, passive: true });
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("resize", closeMenu);
      window.removeEventListener("scroll", closeMenu, { capture: true } as EventListenerOptions);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [supplierComparisonMenu]);

  useEffect(() => {
    if (!supplierComparisonPanelItemId) return;
    const item = itemById.get(supplierComparisonPanelItemId);
    if (!item || item.item_type !== "line") {
      setSupplierComparisonPanelItemId(null);
    }
  }, [itemById, supplierComparisonPanelItemId]);

  return {
    supplierComparisonMenu,
    closeSupplierComparisonContextMenu,
    handleOpenSupplierComparisonContextMenu,
    openSupplierComparisonPanel,
    handleCloseSupplierComparisonPanel,
    activeSupplierComparisonItem,
    activeSupplierComparisonUnit,
    activeSupplierComparison,
    supplierComparisonByItemId,
    bestSupplierPriceIdByItemId,
    isSupplierComparisonLoading,
    supplierComparisonError,
    handleSelectSupplierComparisonAlternative,
  };
}
