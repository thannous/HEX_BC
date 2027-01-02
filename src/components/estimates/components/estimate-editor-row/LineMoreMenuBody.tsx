"use client";

import dynamic from "next/dynamic";
import { EstimateLineNatureSelect } from "./EstimateLineNatureSelect";
import { SUPPLY_ONLY_PREFIX } from "@/lib/estimates/document-mention";
import { LinePricingDetails } from "./LinePricingDetails";
import type { ReactNode } from "react";

import type { EstimateItem, ItemPatch } from "@/components/estimates/components/estimate-editor-row/shared";
import { useEstimateV3SaleCoefficientFo, V3LineStateControls } from "@/components/estimates/v3/V3LineCells";
import { V3SiteCostControl } from "@/components/estimates/v3/V3SiteCostControl";
import { useUiLanguage } from "@/components/i18n/ui-copy";
import { ESTIMATE_QUALITY_FLAG_META } from "@/lib/estimate-quality";
import type { EstimateOutlierFlagKey } from "@/lib/estimates/outlier-detection";
import { VerticalProofDetails } from "./VerticalProofDetails";
import { verticalLineProof } from "@/lib/takeoff/vertical-line-source";
import { hasTakeoffSourceBadge } from "@/lib/takeoff/source-badge";

// Contents of a line's « … » menu, mounted only while the menu is open.
const TakeoffSourceBadge = dynamic(
  () => import("@/components/takeoff/TakeoffSourceBadge").then((module) => module.TakeoffSourceBadge),
  {
    ssr: false,
    loading: () => <span role="status">Chargement de la provenance…</span>,
  }
);

type LineMoreMenuBodyProps = {
  split?: boolean;
  pending?: boolean;
  projectId?: string;
  versionId: string;
  item: EstimateItem;
  isV3: boolean;
  isReadOnly: boolean;
  isOutlierActionPending: boolean;
  hasSupplierComparisonMismatch: boolean;
  actionableOutlierFlags: EstimateOutlierFlagKey[];
  dismissedOutlierSet: Set<EstimateOutlierFlagKey>;
  sourceLevel: string | null;
  sourceExtractedAt: string | null;
  sourceMetadata: unknown;
  lineStateNodes: ReactNode;
  onInsertOuvrage?: (itemId: string) => void;
  onEditSiteCost: () => void;
  onPatchItem: (
    itemId: string,
    patch: ItemPatch,
    options?: { persist?: boolean },
  ) => void;
  onToggleOutlierDismiss: (
    itemId: string,
    flagKey: EstimateOutlierFlagKey,
    dismissed: boolean,
  ) => void;
};

export function LineMoreMenuBody({
  split = false,
  pending = false,
  projectId,
  versionId,
  item,
  isV3,
  isReadOnly,
  isOutlierActionPending,
  hasSupplierComparisonMismatch,
  actionableOutlierFlags,
  dismissedOutlierSet,
  sourceLevel,
  sourceExtractedAt,
  sourceMetadata,
  lineStateNodes,
  onInsertOuvrage,
  onEditSiteCost,
  onPatchItem,
  onToggleOutlierDismiss,
}: LineMoreMenuBodyProps) {
  const saleCoefficientFo = useEstimateV3SaleCoefficientFo();
  const { text: uiText } = useUiLanguage();

  const vertical = verticalLineProof(sourceMetadata);
  return (
    <div className="estimate-line-more__items">
      <LinePricingDetails item={item} isV3={isV3} split={split} disabled={isReadOnly || pending}
        save={(patch) => onPatchItem(item.id, patch, { persist: true })} />
      {onInsertOuvrage ? (
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={isReadOnly}
          onClick={() => onInsertOuvrage(item.id)}
        >
          Insérer un ouvrage après cette ligne
        </button>
      ) : null}
      <div className="estimate-line-more__state">{lineStateNodes}</div>
      {isV3 ? <V3LineStateControls item={item} isReadOnly={isReadOnly} onPatchItem={onPatchItem} /> : null}
      {isV3 && (item.pricing_status === "for_memory" || item.pricing_status === "out_of_scope") ? (
        <EstimateLineNatureSelect item={item} isReadOnly={isReadOnly} onPatchItem={onPatchItem} />
      ) : null}
      {isV3 && !isReadOnly && item.pricing_status === "priced" && item.line_nature === "supply_only" && !item.title.startsWith(SUPPLY_ONLY_PREFIX) ? (
        <p className="text-xs text-muted-foreground">Pour imprimer la mention, commencez le titre par « {SUPPLY_ONLY_PREFIX.trim()} », puis ajoutez un espace et la désignation.</p>
      ) : null}
      {isV3 && item.pricing_status === "priced" ? (
        <V3SiteCostControl
          item={item}
          saleCoefficientFo={saleCoefficientFo}
          isReadOnly={isReadOnly}
          onEditSiteCost={onEditSiteCost}
        />
      ) : null}
      {vertical && <VerticalProofDetails proof={vertical} />}
      {hasTakeoffSourceBadge(item.source_provider) && (!vertical || item.source_job_id) ? (
        <TakeoffSourceBadge
          projectId={projectId}
          versionId={versionId}
          estimateItemId={item.id}
          lineLabel={item.title}
          sourceProvider={item.source_provider}
          sourceJobId={item.source_job_id}
          sourceFileName={item.source_file_name}
          sourcePage={item.source_page}
          sourceLevel={sourceLevel}
          extractedAt={sourceExtractedAt}
          sourceVersionNumber={item.source_version_number}
          sourceMetadata={sourceMetadata}
          cacheToken={item.updated_at}
        />
      ) : null}
      {hasSupplierComparisonMismatch ? (
        <div className="flex flex-wrap items-center gap-1">
          <span className="estimate-supplier-comparison-row-badge">
            Meilleur prix fournisseur disponible
          </span>
        </div>
      ) : null}
      {actionableOutlierFlags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {actionableOutlierFlags.map((flag) => {
            const isDismissed = dismissedOutlierSet.has(flag);
            return (
              <button
                key={`toggle:${flag}`}
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => onToggleOutlierDismiss(item.id, flag, !isDismissed)}
                disabled={isReadOnly || isOutlierActionPending}
                title={uiText(ESTIMATE_QUALITY_FLAG_META[flag].description)}
              >
                {(isDismissed ? uiText("Réactiver {label}") : uiText("Accepter {label}")).replace("{label}", () =>
                  uiText(ESTIMATE_QUALITY_FLAG_META[flag].label),
                )}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
