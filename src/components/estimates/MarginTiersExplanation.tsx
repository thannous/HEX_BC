import { InfoPopover } from "@/components/ui/info-popover";
import { resolveMarginMultiplier, type MarginTier } from "@/lib/estimates/margin-tiers";
import { formatDecimal } from "@/lib/format/fr";
import { formatCurrency, type SupportedEstimateCurrency } from "@/lib/money";

const EXAMPLE_COST_CENTS = 100_000;

/** The rule of the scale and its example, folded beside the title of the tiers. */
export function MarginTiersHelp({ tiers, currency = "EUR" }: Readonly<{
  tiers: MarginTier[];
  currency?: SupportedEstimateCurrency;
}>) {
  const multiplier = resolveMarginMultiplier(EXAMPLE_COST_CENTS, tiers);
  return (
    <InfoPopover size="sm" label="Aide : calcul du barème" title="Calcul du barème">
      <div className="space-y-2">
        <p>Le coefficient du seuil atteint s&apos;applique à tout le devis, pas par tranches.</p>
        <p>
          Exemple : coût de {formatCurrency(EXAMPLE_COST_CENTS, currency)} × {formatDecimal(multiplier, 2)} ={" "}
          {formatCurrency(Math.round(EXAMPLE_COST_CENTS * multiplier), currency)} avant coefficient global, remise et TVA.
        </p>
        <p>Au passage d&apos;un seuil, le prix peut baisser si le coefficient suivant est plus faible.</p>
      </div>
    </InfoPopover>
  );
}

type MarginTiersExplanationProps = {
  tiers: MarginTier[];
  currency?: SupportedEstimateCurrency;
  costSubtotalCents?: number;
  storedMarginMultiplier?: number;
  isFrozen?: boolean;
};

/** The coefficient this quote takes from the scale; nothing while its cost is not known. */
export function MarginTiersExplanation({
  tiers,
  currency = "EUR",
  costSubtotalCents,
  storedMarginMultiplier,
  isFrozen = false,
}: MarginTiersExplanationProps) {
  if (storedMarginMultiplier !== undefined || isFrozen) {
    return (
      <p className="my-2 text-sm text-foreground-secondary">
        {storedMarginMultiplier !== undefined
          ? `Coefficient appliqué au devis figé : ×${formatDecimal(storedMarginMultiplier, 2)}.`
          : "Coefficient appliqué inconnu pour ce devis figé."}
        {" "}Ses montants enregistrés sont conservés.
      </p>
    );
  }
  if (costSubtotalCents === undefined) return null;
  return (
    <p className="my-2 text-sm text-foreground-secondary">
      Pour ce devis : coût de {formatCurrency(costSubtotalCents, currency)} →
      {" "}coefficient ×{formatDecimal(resolveMarginMultiplier(costSubtotalCents, tiers), 2)} selon le barème.
    </p>
  );
}
