"use client";

import { Button } from "@/components/ui/button";
import { Disclosure } from "@/components/ui/disclosure";
import { NETWORKS, NETWORK_CODES, type NetworkCode } from "@/lib/takeoff/trade-keys";
import {
  EMPTY_TARGETED_REVIEW_FILTERS,
  LOT_VALUE_PREFIX,
  TARGETED_REVIEW_CATEGORY_LABELS,
  TARGETED_REVIEW_FACETS,
  hasTargetedReviewFilters,
  largeAmountsSummary,
  type LargeAmounts,
  type TargetedReviewFacet,
  type TargetedReviewFilterResult,
  type TargetedReviewFilters,
  type TargetedReviewFlag,
  type TargetedReviewView,
} from "@/lib/takeoff/targeted-review-filters";
import { cn } from "@/lib/utils";

// TI-701 (D13): the targeted review's filters, above its lines. The view is one choice, as before (« À revoir »,
// « Blocages », « Règle en échec », « Incertaines »); « Gros montants », « Hypothèses » and « Non chiffré » are toggles;
// « Réseau ou lot », « Niveau ou zone » and « Plan et indice » are the values the lines hold, checkboxes that a keyboard
// reaches and the review's shortcuts leave alone. The view stays in sight; the rest folds under « Filtres », with the
// number applied, so the lines keep the panel. Every choice shows its count.

const VIEWS: ReadonlyArray<[TargetedReviewView, string]> = [
  ["all", "À revoir"], ["blocked", "Blocages"], ["rule_failed", "Règle en échec"], ["uncertain", "Incertaines"],
];
const FLAGS: ReadonlyArray<[TargetedReviewFlag, string]> = [["large", "Gros montants"], ["hypotheses", "Hypothèses"], ["unpriced", "Non chiffré"]];
export const TARGETED_REVIEW_FACET_LABELS: Record<TargetedReviewFacet, string> = {
  network: "Réseau ou lot", location: "Niveau ou zone", plan: "Plan et indice", category: "Catégorie",
};
const FLAG_LABELS = Object.fromEntries(FLAGS) as Record<TargetedReviewFlag, string>;

/** A value of a kind as the reviewer reads it. */
export function targetedReviewValueLabel(facet: TargetedReviewFacet, value: string, lots: ReadonlyMap<string, string>,
  subNetworks: ReadonlyMap<string, string> = new Map()) {
  if (facet === "network") {
    if (value.startsWith(LOT_VALUE_PREFIX)) return `Lot · ${lots.get(value.slice(LOT_VALUE_PREFIX.length)) ?? "inconnu"}`;
    if ((NETWORK_CODES as readonly string[]).includes(value)) return `${value} · ${NETWORKS[value as NetworkCode].label}`;
    // A sub-network as its plan labels print it (targetedReviewSubNetworkNames): « EF · EF-Nord ».
    return subNetworks.get(value) ?? value;
  }
  if (facet === "category") return TARGETED_REVIEW_CATEGORY_LABELS[value as keyof typeof TARGETED_REVIEW_CATEGORY_LABELS] ?? value;
  const [first, second] = value.split("|");
  if (facet === "location") return [first, second].filter(Boolean).join(" · ") || value;
  return second ? `${first} · indice ${second}` : first;
}

const count = (value: number) => <span className="tabular-nums text-muted-foreground">{value}</span>;

export type TargetedReviewFiltersProps = {
  filters: TargetedReviewFilters;
  result: TargetedReviewFilterResult;
  /** The toggles the job holds data for; the others are not offered. */
  available: Record<TargetedReviewFlag, boolean>;
  /** The amounts are still read: the toggles that need them wait. */
  pricingPending: boolean;
  large: LargeAmounts | null;
  /** The large lines among the lines to review. */
  largeToReview: number;
  lots: ReadonlyMap<string, string>;
  /** The sub-networks' values as the reviewer reads them (targetedReviewSubNetworkNames). */
  subNetworks?: ReadonlyMap<string, string>;
  onChange: (filters: TargetedReviewFilters) => void;
};

export function TargetedReviewFilterBar({ filters, result, available, pricingPending, large, largeToReview, lots, subNetworks, onChange }: Readonly<TargetedReviewFiltersProps>) {
  const ignoredFlags = result.ignored.filter((kind): kind is TargetedReviewFlag => kind in FLAG_LABELS);
  const ignoredFacets = result.ignored.filter((kind): kind is TargetedReviewFacet => kind in TARGETED_REVIEW_FACET_LABELS);
  const facets = TARGETED_REVIEW_FACETS.filter((facet) => result.counts.facets[facet].length > 0);
  const flags = FLAGS.filter(([flag]) => available[flag]);
  const applied = flags.filter(([flag]) => filters[flag]).length + facets.reduce((total, facet) => total + filters[facet].length, 0);
  const toggle = (facet: TargetedReviewFacet, value: string, checked: boolean) =>
    onChange({ ...filters, [facet]: checked ? [...filters[facet], value] : filters[facet].filter((entry) => entry !== value) });
  return (
    <div role="group" aria-label="Filtrer les lignes" className="space-y-1">
      <div className="flex flex-wrap items-center gap-1">
        {VIEWS.map(([value, label]) => (
          <Button key={value} size="xs" variant="ghost" aria-pressed={filters.view === value} onClick={() => onChange({ ...filters, view: value })}>
            {label}{result.counts.view[value] ? <> {count(result.counts.view[value])}</> : null}
          </Button>
        ))}
        {hasTargetedReviewFilters(filters) ? (
          <Button size="xs" variant="link" className="px-2" onClick={() => onChange(EMPTY_TARGETED_REVIEW_FILTERS)}>
            Effacer les filtres
          </Button>
        ) : null}
      </div>
      {filters.large && available.large && large ? (
        <p role="status" className="text-xs text-foreground-secondary">{largeAmountsSummary(large, largeToReview)}</p>
      ) : null}
      {pricingPending ? <p role="status" className="text-xs text-muted-foreground">Chargement des montants du métré…</p>
        : ignoredFlags.length > 0 ? (
          <p role="status" className="text-xs text-warning">
            {`Montants indisponibles pour ce métré : ${ignoredFlags.map((flag) => `« ${FLAG_LABELS[flag]} »`).join(" et ")} ${ignoredFlags.length > 1 ? "sont ignorés" : "est ignoré"}.`}
          </p>
        ) : null}
      {ignoredFacets.length > 0 ? (
        <p role="status" className="text-xs text-warning">
          {`Aucune ligne ne porte ${ignoredFacets.map((facet) => `« ${TARGETED_REVIEW_FACET_LABELS[facet]} »`).join(" ni ")} : ${ignoredFacets.length > 1 ? "ces filtres sont ignorés" : "ce filtre est ignoré"}.`}
        </p>
      ) : null}
      {flags.length > 0 || facets.length > 0 ? (
        <Disclosure label="Filtres" count={applied > 0 ? applied : undefined} contentClassName="space-y-4 pt-2">
          {flags.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {flags.map(([flag, label]) => (
                <Button key={flag} size="xs" variant="ghost" aria-pressed={filters[flag]} onClick={() => onChange({ ...filters, [flag]: !filters[flag] })}>
                  {label} {count(result.counts[flag])}
                </Button>
              ))}
            </div>
          ) : null}
          {facets.map((facet) => (
            <fieldset key={facet} className="min-w-0">
              <legend className="px-2 pb-1 text-xs font-semibold text-foreground">{TARGETED_REVIEW_FACET_LABELS[facet]}</legend>
              {result.counts.facets[facet].map(({ value, count: lines }) => {
                const checked = filters[facet].includes(value);
                const label = targetedReviewValueLabel(facet, value, lots, subNetworks);
                return (
                  <label key={value} className={cn("flex min-h-7 cursor-pointer items-center gap-2 rounded-tag px-2 text-xs pointer-coarse:min-h-11",
                    lines === 0 && !checked ? "text-muted-foreground" : "text-foreground")}>
                    <input type="checkbox" checked={checked} onChange={(event) => toggle(facet, value, event.currentTarget.checked)} />
                    <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>{" "}
                    {count(lines)}
                  </label>
                );
              })}
            </fieldset>
          ))}
        </Disclosure>
      ) : null}
    </div>
  );
}
