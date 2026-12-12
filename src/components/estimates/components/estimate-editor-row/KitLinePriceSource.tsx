"use client";

import { useEffect, useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { EstimateItem, ItemPatch } from "@/components/estimates/components/estimate-editor-row/shared";
import { fetchEstimateLinePriceSources } from "@/lib/estimates/assemblies-client";
import {
  formatKitTariffDay,
  kitLineSourcePatch,
  localDay,
  selectedTariffExpiredSince,
  type EstimateLinePriceSources,
  type KitLineSourceKey,
} from "@/lib/estimates/kit-price-sources";
import { formatCurrency, normalizeEstimateCurrency } from "@/lib/money";
import { referenceQuantityWarning, type PriceSelectionOptions } from "@/lib/estimates/reference-quantity";
import { estimateLineUnit } from "@/lib/estimates/supplier-offer-units";

type PriceLine = Pick<EstimateItem, "id" | "version_id" | "title" | "selected_supplier_price_id"> &
  Partial<Pick<EstimateItem, "quantity" | "unit_code" | "description">>;
type PatchItem = (itemId: string, patch: ItemPatch, options?: PriceSelectionOptions) => void;
type LoadSources = (versionId: string, itemId: string) => Promise<EstimateLinePriceSources>;

const stop = (event: { stopPropagation: () => void }) => event.stopPropagation();
const errorText = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "Impossible de charger les sources de prix de la ligne.";

/**
 * Kits lot C: the price source of an article line inserted from a kit. « Source du prix » opens the choice between the
 * article's reference price and its tariffs valid today; a tariff that expired after it was chosen stays on the line
 * (the estimate never changes by itself), which says « Tarif expiré depuis le … » and offers « Prendre le prix de
 * référence ». The kit's price recomputes from its lines as after any line change; an imposed price stays imposed.
 */
export function KitLinePriceSource({
  item,
  isV3,
  isReadOnly,
  hideEditingActions = false,
  onPatchItem,
  loadSources = fetchEstimateLinePriceSources,
  today = localDay(),
}: {
  item: PriceLine & Pick<EstimateItem, "product_id" | "selected_supplier_details">;
  isV3: boolean;
  isReadOnly: boolean;
  hideEditingActions?: boolean;
  onPatchItem: PatchItem;
  loadSources?: LoadSources;
  today?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lineLabel = item.title || "sans titre";
  const details = item.selected_supplier_details?.price_id === item.selected_supplier_price_id
    ? item.selected_supplier_details : null;
  const expiredSince = item.selected_supplier_price_id ? selectedTariffExpiredSince(details, today) : null;
  const canEdit = !isReadOnly && !hideEditingActions;

  useEffect(() => { if (open && isReadOnly) setOpen(false); }, [open, isReadOnly]);

  const takeReference = async () => {
    setBusy(true);
    setError(null);
    try {
      const sources = await loadSources(item.version_id, item.id);
      const patch = kitLineSourcePatch(sources, "reference", isV3);
      if (patch) onPatchItem(item.id, patch, { persist: true, referencePrice: sources.reference_price });
    } catch (loadError) {
      setError(errorText(loadError));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid="estimate-line-kit-price-source"
      onClick={stop} onDoubleClick={stop} onMouseDown={stop} onKeyDown={stop}>
      {expiredSince ? (
        <span className="font-medium text-warning" data-testid="estimate-line-tariff-expired">
          Tarif expiré depuis le {formatKitTariffDay(expiredSince)}
        </span>
      ) : null}
      {canEdit && expiredSince ? (
        <button type="button" className="font-medium text-brand-blue underline underline-offset-2 disabled:opacity-60"
          aria-label={`Prendre le prix de référence pour ${lineLabel}`} disabled={busy} onClick={() => void takeReference()}>
          Prendre le prix de référence
        </button>
      ) : null}
      {canEdit ? (
        <button type="button" className="font-medium text-brand-blue underline underline-offset-2"
          aria-label={`Source du prix de ${lineLabel}`} onClick={() => setOpen(true)}>
          Source du prix
        </button>
      ) : null}
      {error ? <span role="alert" className="text-danger">{error}</span> : null}
      {open && canEdit ? (
        <span hidden onClick={stop} onDoubleClick={stop} onMouseDown={stop} onPointerDown={stop} onContextMenu={stop}
          onKeyDown={(event) => { if (event.key !== "Escape") event.stopPropagation(); }}>
          <KitLinePriceSourceDialog item={item} isV3={isV3} loadSources={loadSources} onPatchItem={onPatchItem}
            onClose={() => setOpen(false)} />
        </span>
      ) : null}
    </div>
  );
}

function KitLinePriceSourceDialog({ item, isV3, loadSources, onPatchItem, onClose }: {
  item: PriceLine;
  isV3: boolean;
  loadSources: LoadSources;
  onPatchItem: PatchItem;
  onClose: () => void;
}) {
  const formId = useId();
  const [sources, setSources] = useState<EstimateLinePriceSources | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choice, setChoice] = useState<KitLineSourceKey | null>(null);
  const lineLabel = item.title || "sans titre";

  useEffect(() => {
    let active = true;
    loadSources(item.version_id, item.id).then(
      (loaded) => {
        if (!active) return;
        setSources(loaded);
        const held = loaded.tariffs.some((tariff) => tariff.supplier_price_id === item.selected_supplier_price_id);
        setChoice(item.selected_supplier_price_id ? (held ? item.selected_supplier_price_id : null) : "reference");
      },
      (error: unknown) => { if (active) setLoadError(errorText(error)); },
    );
    return () => { active = false; };
  }, [item.id, item.selected_supplier_price_id, item.version_id, loadSources]);

  const currency = normalizeEstimateCurrency(sources?.currency) ?? "EUR";
  const price = (cents: number) => formatCurrency(cents, currency);
  // The server reads the saved line, which lags the editor until its autosave: the tariff the line holds now is the
  // one that counts, so a tariff already replaced on screen is never announced as the line's.
  const current = sources?.current && sources.current.supplier_price_id === item.selected_supplier_price_id
    ? sources.current
    : null;
  const currentExpiredSince = current && sources ? selectedTariffExpiredSince(current, sources.day) : null;
  const warning = sources?.reference_price
    ? referenceQuantityWarning(item.quantity, estimateLineUnit(item, isV3 ? 3 : 1), sources.reference_price) : null;

  const apply = () => {
    if (!sources || !choice) return;
    const patch = kitLineSourcePatch(sources, choice, isV3);
    if (patch) onPatchItem(item.id, patch, { persist: true, referencePrice: choice === "reference" ? sources.reference_price : undefined });
    onClose();
  };

  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Source du prix</DialogTitle>
          <DialogDescription>
            {lineLabel}. Le prix de l’ouvrage se recalcule avec ses lignes ; un prix imposé reste imposé.
          </DialogDescription>
        </DialogHeader>
        <form className="flex min-h-0 flex-col gap-4" aria-label={`Source du prix de ${lineLabel}`} noValidate
          onSubmit={(event) => { event.preventDefault(); event.stopPropagation(); apply(); }}>
          <DialogBody className="flex flex-col gap-2 text-sm">
            {loadError ? <p role="alert" className="text-danger">{loadError}</p> : null}
            {!sources && !loadError ? <p>Chargement des tarifs…</p> : null}
            {sources ? (
              <>
                {current && currentExpiredSince ? (
                  <p className="text-warning" data-testid="kit-line-current-tariff-expired">
                    Le tarif retenu ({current.supplier_name ?? "fournisseur"}) est expiré depuis le{" "}
                    {formatKitTariffDay(currentExpiredSince)}. La ligne garde son prix tant que vous ne choisissez pas
                    une autre source.
                  </p>
                ) : null}
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 font-medium">
                    Article {sources.product_reference ? `${sources.product_reference} · ` : ""}{sources.product_designation}
                  </legend>
                  <label className="flex items-center gap-2">
                    <input type="radio" name={`${formId}-source`} value="reference" checked={choice === "reference"}
                      onChange={() => setChoice("reference")} />
                    <span>Prix de référence — {price(sources.reference_price_cents)}</span>
                  </label>
                  {warning && <p className="text-xs font-medium text-warning">{warning}</p>}
                  {sources.tariffs.map((tariff) => (
                    <label key={tariff.supplier_price_id} className="flex items-center gap-2">
                      <input type="radio" name={`${formId}-source`} value={tariff.supplier_price_id}
                        checked={choice === tariff.supplier_price_id} onChange={() => setChoice(tariff.supplier_price_id)} />
                      <span>
                        {tariff.supplier_name}{tariff.supplier_reference ? ` · ${tariff.supplier_reference}` : ""} —{" "}
                        {price(tariff.line_price_cents)}
                        <span className="text-muted-foreground">
                          {" "}(valable jusqu’au {formatKitTariffDay(tariff.validity_end)}{tariff.validity_state === "watch" ? ", à surveiller" : ""})
                        </span>
                      </span>
                    </label>
                  ))}
                  {sources.tariffs.length === 0 ? (
                    <p className="text-muted-foreground">Aucun tarif fournisseur valable aujourd’hui pour cet article.</p>
                  ) : null}
                </fieldset>
              </>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" onClick={onClose}>Annuler</Button>
            <Button type="submit" variant="primary" size="lg" disabled={!sources || !choice}>Appliquer</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
