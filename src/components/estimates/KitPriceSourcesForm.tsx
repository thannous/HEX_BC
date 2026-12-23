"use client";

import { useId, useMemo, useState } from "react";

import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/native-select";
import {
  formatKitTariffDay,
  kitLineKey,
  kitKfoChanges,
  kitPriceChoices,
  kitPriceSuppliers,
  resolveKitLineSource,
  type KitLineSourceKey,
  type KitPriceChoice,
  type KitPriceLine,
  type KitPriceOptions,
  type KitTariff,
} from "@/lib/estimates/kit-price-sources";
import { PRECISE_FORMAT } from "@/lib/format/fr";
import { formatCurrency, normalizeEstimateCurrency } from "@/lib/money";
import { displayUnit } from "@/lib/units/display";

type KitPriceSourcesFormProps = {
  options: KitPriceOptions;
  isInserting: boolean;
  error: string | null;
  onBack: () => void;
  /** The choices of each kit, in the order of options.kits. */
  onConfirm: (choicesByKit: Array<{ assemblyId: string; choices: KitPriceChoice[] }>) => void;
};


function formatPrice(cents: number, currency: string) {
  return formatCurrency(cents, normalizeEstimateCurrency(currency) ?? "EUR");
}

function tariffLabel(tariff: KitTariff, currency: string) {
  const reference = tariff.supplier_reference?.trim();
  const unit = tariff.unit?.trim();
  const until = tariff.validity_state === "watch" ? ` (jusqu’au ${formatKitTariffDay(tariff.validity_end)})` : "";
  return `${tariff.supplier_name}${reference ? ` · ${reference}` : ""} — ${formatPrice(tariff.line_price_cents, currency)}${unit ? ` / ${displayUnit(unit)}` : ""}${until}`;
}

function referenceLabel(line: KitPriceLine, currency: string) {
  return line.reference_price_cents > 0
    ? `Prix de référence — ${formatPrice(line.reference_price_cents, currency)}`
    : "Prix de référence — aucun prix validé";
}

/**
 * Kits lot B, the insertion form: where the prices of the kits' article lines come from. The reference price by
 * default; one global supplier for every line it has a valid tariff for; then one line at a time. Free and labour
 * lines are not listed: they keep what the kit says.
 */
export function KitPriceSourcesForm({ options, isInserting, error, onBack, onConfirm }: KitPriceSourcesFormProps) {
  const idPrefix = useId();
  const [globalSupplierId, setGlobalSupplierId] = useState<string | null>(null);
  const [overrides, setOverrides] = useState<Record<string, KitLineSourceKey>>({});
  const suppliers = useMemo(() => kitPriceSuppliers(options), [options]);
  const kitCount = options.kits.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="kit-price-sources-form">
      <div className="flex-1 overflow-auto p-4">
        <h3 className="text-base font-semibold text-foreground">
          {suppliers.length ? "Prix des articles" : "Coefficients du devis"}
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          {suppliers.length
            ? "Chaque article reprend son prix de référence. Vous pouvez choisir un tarif fournisseur valable aujourd’hui."
            : "Les coefficients suivants diffèrent de l’ouvrage. Les prix de référence sont conservés."}
        </p>

        {suppliers.length > 0 && <div className="mt-4 grid max-w-xl gap-2">
          <FieldLabel htmlFor={`${idPrefix}-supplier`}>Prendre les prix chez</FieldLabel>
          <NativeSelect
            id={`${idPrefix}-supplier`}
            value={globalSupplierId ?? ""}
            disabled={isInserting}
            onChange={(event) => {
              setGlobalSupplierId(event.target.value || null);
              setOverrides({});
            }}
          >
            <option value="">Aucun fournisseur : prix de référence</option>
            {suppliers.map((supplier) => (
              <option key={supplier.supplierId} value={supplier.supplierId}>
                {`${supplier.name}, quand il a un tarif valable (${supplier.lineCount} ligne${supplier.lineCount > 1 ? "s" : ""})`}
              </option>
            ))}
          </NativeSelect>
          <p className="text-xs text-muted-foreground">
            Les lignes sans tarif valable chez ce fournisseur gardent le prix de référence. Chaque ligne peut ensuite
            prendre un autre tarif.
          </p>
        </div>}

        {options.kits.map((kit) => (
          <section key={kit.assembly_id} className="mt-6" aria-label={`Prix des articles de ${kit.name}`}>
            <h4 className="text-sm font-semibold text-foreground">{kit.name}</h4>
            {kitKfoChanges(kit, globalSupplierId, overrides).map(change => (
              <p key={change.id} className="mt-2 text-sm text-warning">
                {change.title} · K FO {PRECISE_FORMAT.format(change.model)} → {PRECISE_FORMAT.format(change.value)} · {change.reason}
              </p>
            ))}
            {!suppliers.length ? null : kit.lines.length === 0 ? (
              <p className="mt-1 text-sm text-muted-foreground">Aucune ligne liée à un article.</p>
            ) : (
              <div className="mt-2 table-scroll rounded-control border border-border" role="region"
                aria-label={`Lignes d’articles de ${kit.name}`} tabIndex={0}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Ligne</th>
                      <th>Unité</th>
                      <th>Source du prix</th>
                      <th className="text-right">Prix unitaire</th>
                    </tr>
                  </thead>
                  <tbody>
                    {kit.lines.map((line) => {
                      const key = kitLineKey(kit.assembly_id, line);
                      const source = resolveKitLineSource(line, globalSupplierId, overrides[key]);
                      const value = source.kind === "supplier" ? source.tariff.supplier_price_id : "reference";
                      return (
                        <tr key={key}>
                          <td>
                            <span className="block font-medium text-foreground">{line.title}</span>
                            <span className="block text-xs text-muted-foreground">
                              {[line.product_reference, line.product_designation].filter(Boolean).join(" · ")}
                            </span>
                          </td>
                          <td>{displayUnit(line.unit) || "-"}</td>
                          <td className="min-w-64">
                            {line.tariffs.length === 0 ? (
                              <span className="text-sm text-muted-foreground">{referenceLabel(line, options.currency)}</span>
                            ) : (
                              <NativeSelect
                                size="sm"
                                aria-label={`Source du prix de ${line.title}`}
                                value={value}
                                disabled={isInserting}
                                onChange={(event) => setOverrides((previous) => ({ ...previous, [key]: event.target.value }))}
                              >
                                <option value="reference">{referenceLabel(line, options.currency)}</option>
                                {line.tariffs.map((tariff) => (
                                  <option key={tariff.supplier_price_id} value={tariff.supplier_price_id}>
                                    {tariffLabel(tariff, options.currency)}
                                  </option>
                                ))}
                              </NativeSelect>
                            )}
                          </td>
                          <td className="text-right tabular-nums">{formatPrice(source.priceCents, options.currency)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
      </div>

      <div className="border-t border-border p-4">
        {error ? <Alert variant="danger" className="mb-4">{error}</Alert> : null}
        <div className="flex flex-wrap items-center justify-end gap-4">
          <Button variant="outline" size="lg" onClick={onBack} disabled={isInserting}>
            Retour
          </Button>
          <Button
            size="lg"
            loading={isInserting}
            onClick={() => onConfirm(options.kits.map((kit) => ({
              assemblyId: kit.assembly_id,
              choices: kitPriceChoices(kit, globalSupplierId, overrides),
            })))}
          >
            {kitCount > 1 ? `Ajouter les ${kitCount} ouvrages` : `Ajouter « ${options.kits[0]?.name ?? "l’ouvrage"} »`}
          </Button>
        </div>
      </div>
    </div>
  );
}
