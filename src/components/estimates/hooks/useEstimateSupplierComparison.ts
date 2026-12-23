"use client";

import { compareOffersForLine, comparisonLineTotal } from "../supplier-comparison-amounts";
import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";
import { offerSelectionPatch, type OfferSelectionPatch } from "@/lib/estimates/pricing-round";

import { GridOfferCacheContext, RetainOfferContext } from "../editor/selected-grid-offer";
import { useContext, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";

import type { SupplierComparisonAlternative } from "@/components/estimates/SupplierComparisonPanel";
import { useEstimateV3IsActive } from "@/components/estimates/v3/V3LineCells";
import type { Database } from "@/types/database";
import { supplierOfferIneligibility } from "@/lib/estimates/supplier-offer-eligibility";
import { userErrorMessage } from "@/lib/http/user-error-message";

type EstimateItem = Database["public"]["Tables"]["estimate_items"]["Row"];

type SupplierComparisonContextMenuState = {
  itemId: string;
  x: number;
  y: number;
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
    patch: OfferSelectionPatch,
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
  const [panel, setPanel] = useState<{ itemId: string; versionId: string } | null>(null);
  const supplierComparisonPanelItemId = panel?.versionId === versionId ? panel.itemId : null;
  const [supplierComparisonByItemId, setSupplierComparisonByItemId] = useState<
    Record<string, SupplierComparisonResult>
  >({});
  const toolCache = useContext(GridOfferCacheContext);
  useLayoutEffect(() => {
    if (!toolCache) return;
    toolCache.current = supplierComparisonByItemId;
    return () => { toolCache.current = {}; };
  }, [toolCache, supplierComparisonByItemId]);
  const retainOffer = useContext(RetainOfferContext);
  useLayoutEffect(() => {
    if (!retainOffer) return;
    retainOffer.current = (itemId, patch) => onPatchItemWithSuggestionTracking(itemId, patch, { persist: true });
    return () => { retainOffer.current = null; };
  }, [retainOffer, onPatchItemWithSuggestionTracking]);
  const [isSupplierComparisonLoading, setIsSupplierComparisonLoading] = useState(false);
  const [supplierComparisonError, setSupplierComparisonError] = useState<string | null>(
    null
  );
  const itemByIdRef = useRef(itemById);
  itemByIdRef.current = itemById;
  useLayoutEffect(() => {
    itemByIdRef.current = itemById;
  }, [itemById]);

  const closeSupplierComparisonContextMenu = useCallback(() => {
    setSupplierComparisonMenu(null);
  }, []);

  const readComparison = useEffectEvent(fetchSupplierComparison);

  // The router can hide an editor, clean up its effects and later restore its
  // state. Pair each read with its cleanup so an open panel resumes on return.
  useLayoutEffect(() => {
    if (!panel) return;
    if (panel.versionId !== versionId) {
      setPanel(null);
      setIsSupplierComparisonLoading(false);
      return;
    }
    if (!versionId) {
      setSupplierComparisonError("Version de devis invalide.");
      setIsSupplierComparisonLoading(false);
      return;
    }

    const controller = new AbortController();
    const { signal } = controller;
    const { itemId } = panel;
    setIsSupplierComparisonLoading(true);
    setSupplierComparisonError(null);
    async function load() {
      try {
        const comparison = await readComparison(versionId, itemId, signal);
        if (signal.aborted) return;
        setSupplierComparisonByItemId((prev) => ({ ...prev, [itemId]: comparison }));
      } catch (error) {
        if (signal.aborted) return;
        setSupplierComparisonError(userErrorMessage(error, "Impossible de charger la comparaison fournisseurs."));
      } finally {
        if (!signal.aborted) setIsSupplierComparisonLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [panel, versionId]);

  const openSupplierComparisonPanel = useCallback(
    (itemId: string) => {
      const item = itemByIdRef.current.get(itemId);
      if (!item || item.item_type !== "line") return;
      setPanel({ itemId, versionId });
      setIsSupplierComparisonLoading(true);
      setSupplierComparisonError(null);
    },
    [versionId]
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
    setPanel(null);
    setSupplierComparisonError(null);
    setIsSupplierComparisonLoading(false);
  }, []);

  const activeSupplierComparisonItem = useMemo(() => {
    if (!supplierComparisonPanelItemId) return null;
    const item = itemById.get(supplierComparisonPanelItemId);
    return item && item.item_type === "line" ? item : null;
  }, [itemById, supplierComparisonPanelItemId]);
  const isV3 = useEstimateV3IsActive();
  const bestSupplierPriceIdByItemId = useMemo(() => {
    const ids: Record<string, string> = {};
    for (const comparison of Object.values(supplierComparisonByItemId)) {
      const item = itemById.get(comparison.item_id);
      if (!item) continue;
      const { cheapest } = compareOffersForLine(comparison.alternatives, {
        currency: estimateCurrency, quantity: item.quantity, unit: estimateLineUnit(item, isV3 ? 3 : 1), isV3,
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
    ? estimateLineUnit(activeSupplierComparisonItem, isV3 ? 3 : 1)
    : null;

  const activeSupplierComparison =
    supplierComparisonPanelItemId && !isSupplierComparisonLoading && !supplierComparisonError
      ? supplierComparisonByItemId[supplierComparisonPanelItemId] ?? null
      : null;

  const handleSelectSupplierComparisonAlternative = useCallback(
    (alternative: SupplierComparisonAlternative) => {
      if (isReadOnly || !activeSupplierComparisonItem) return;
      // The same price ID may have a different amount after a refresh.
      if (!activeSupplierComparison?.alternatives.includes(alternative)) return;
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

      onPatchItemWithSuggestionTracking(
        activeSupplierComparisonItem.id,
        offerSelectionPatch(alternative, activeSupplierComparisonUnit, isV3),
        { persist: true }
      );
      setPanel(null);
    },
    [
      activeSupplierComparison,
      activeSupplierComparisonItem,
      activeSupplierComparisonUnit,
      estimateCurrency,
      isReadOnly,
      isV3,
      onPatchItemWithSuggestionTracking,
    ]
  );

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
      handleCloseSupplierComparisonPanel();
    }
  }, [itemById, supplierComparisonPanelItemId, handleCloseSupplierComparisonPanel]);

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
