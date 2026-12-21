"use client";

import { useWorkshopColumnsHidden } from "@/components/estimates/context/EstimateColumnOrderContext";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ESTIMATE_QUALITY_FLAG_META, type EstimateQualityFlagKey } from "@/lib/estimate-quality";
import type { EstimateOutlierFlagKey } from "@/lib/estimates/outlier-detection";
import { EstimateLineTruthBadges } from "./EstimateLineTruthBadges";
import { getQualityFlagCellTarget, type EstimateItem } from "./shared";

const FAMILY_HINT = "Famille FO à préciser";

type LineStateBadgesProps = {
  item: EstimateItem;
  rowId: string;
  isV3: boolean;
  siteCostLabel: string | null;
  qualityFlags: readonly EstimateQualityFlagKey[];
  dismissedOutlierBadges: readonly EstimateOutlierFlagKey[];
  isLaborSplitEnabled: boolean;
  isLaborRoleVisible: boolean;
  compact?: boolean;
};

export function LineStateBadges({
  item, rowId, isV3, siteCostLabel, qualityFlags, dismissedOutlierBadges,
  isLaborSplitEnabled, isLaborRoleVisible, compact = false,
}: LineStateBadgesProps) {
  const { text: uiText } = useUiLanguage();
  const hideWorkshop = useWorkshopColumnsHidden();
  const needsFamily = isV3 && item.pricing_status === "priced" &&
    !item.supply_type_id && Number(item.unit_price_ht_cents) > 0;

  return (
    <>
      <EstimateLineTruthBadges item={item} />
      {siteCostLabel ? (
        <span className="text-xs text-slate-600" data-testid="estimate-line-site-cost-badge" title={siteCostLabel}>
          Coût chantier
        </span>
      ) : null}
      {needsFamily ? (
        <span role="status" className="inline-flex shrink-0 text-xs text-warning">
          {compact ? (
            <Tooltip toggleable>
              <TooltipTrigger
                type="button"
                aria-label={FAMILY_HINT}
                className="cursor-help rounded-full border border-warning-border bg-warning-subtle px-1 py-1 text-micro font-medium leading-tight whitespace-nowrap focus-visible:outline-2 focus-visible:outline-primary"
              >
                FO ?
              </TooltipTrigger>
              <TooltipContent>{FAMILY_HINT}</TooltipContent>
            </Tooltip>
          ) : FAMILY_HINT}
        </span>
      ) : null}
      {qualityFlags.length > 0 || dismissedOutlierBadges.length > 0 ? (
        <div className="estimate-quality-dots">
          {qualityFlags.slice(0, 3).map((flag) => {
            const targetColumn = getQualityFlagCellTarget(flag, {
              isLaborSplitEnabled,
              isLaborRoleVisible, hideWorkshop,
            });
            const isClickable = Boolean(targetColumn);
            const focusTargetCell = () => {
              if (!targetColumn) {
                return;
              }

              const cellId = `${rowId}::${targetColumn}`;
              const el = document.querySelector<HTMLElement>(
                `[data-cell-id="${cellId}"]`,
              );
              el?.focus();
            };

            if (isClickable) {
              return (
                <span
                  key={flag}
                  className={flag === "missing_labor_role" && isV3
                    ? "cursor-pointer whitespace-nowrap rounded-tag bg-warning-subtle px-1 text-xs font-medium text-warning"
                    : `estimate-quality-dot estimate-quality-dot--${flag.replace(/_/g, "-")}`}
                  title={uiText("{label} — Cliquer pour aller au champ").replace("{label}", () => uiText(ESTIMATE_QUALITY_FLAG_META[flag].label))}
                  role="button"
                  aria-label={flag === "missing_labor_role" && isV3 ? uiText("Pose à chiffrer") : undefined}
                  tabIndex={0}
                  onClick={focusTargetCell}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      focusTargetCell();
                    }
                  }}
                >{flag === "missing_labor_role" && isV3 ? "Pose à chiffrer" : null}</span>
              );
            }

            return (
              <span
                key={flag}
                className={`estimate-quality-dot estimate-quality-dot--${flag.replace(/_/g, "-")}`}
                title={uiText(ESTIMATE_QUALITY_FLAG_META[flag].label)}
              />
            );
          })}
          {qualityFlags.length > 3 ? (
            <span
              className="estimate-quality-overflow"
              title={qualityFlags
                .slice(3)
                .map((flag) => uiText(ESTIMATE_QUALITY_FLAG_META[flag].label))
                .join(", ")}
            >
              +{qualityFlags.length - 3}
            </span>
          ) : null}
          {dismissedOutlierBadges.map((flag) => (
            <span
              key={`dismissed:${flag}`}
              className="estimate-quality-dot estimate-quality-dot--dismissed"
              title={uiText("{label} (accepté)").replace("{label}", () => uiText(ESTIMATE_QUALITY_FLAG_META[flag].label))}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}
