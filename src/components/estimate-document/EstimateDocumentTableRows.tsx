import { isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import {
  EMPTY_SECTION_TOTALS,
  type EstimateDocumentRow,
  type EstimateDocumentLineSplit,
  type EstimateDocumentV3Line,
  type EstimateItem,
} from "@/lib/estimates/prepare-estimate-document-data";
import { isPoseOnlyLine, poseOnlyDesignation } from "@/lib/estimates/line-nature";
import { ESTIMATE_V3_STATUS_DOCUMENT_LABELS } from "@/lib/estimates/v3-document-presentation";
import { type SectionTotals } from "@/lib/estimate-calculations";
import {
  formatCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import type { EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";
import { QUANTITY_FORMAT } from "@/lib/format/fr";

import { EstimateDocumentRows, type DocumentRowText } from "./EstimateDocumentRows";

type EstimateDocumentTableRowsProps = {
  rows: EstimateDocumentRow[];
  numberingById: Record<string, string>;
  sectionTotalsById: Record<string, SectionTotals>;
  lineSplitsById: Record<string, EstimateDocumentLineSplit>;
  lineUnitPriceHtById: Record<string, number>;
  currency: SupportedEstimateCurrency;
  layout: EstimatePdfLayoutOptions;
  /** Lot 2, sous-lot 2.7 : lignes d'un document v3 (unité du référentiel, brut, statut). */
  v3LinesById?: Record<string, EstimateDocumentV3Line>;
};

function resolveTitle(item: EstimateItem) {
  const title = item.title?.trim();
  return title || "Sans titre";
}

/** Resolve kits, amounts and labels before rendering. React can now stream a list
 * of visible values instead of a second tree of every cell and its attributes. */
export function estimateDocumentRowText({
  rows,
  numberingById,
  sectionTotalsById,
  lineSplitsById,
  lineUnitPriceHtById,
  currency,
  layout,
  v3LinesById,
}: EstimateDocumentTableRowsProps): DocumentRowText[] {
  const hidden = kitComponentIds(rows.map(row => row.item));
  const result: DocumentRowText[] = [];
  for (const { item, depth } of rows) {
    if (hidden.has(item.id)) continue;
    const title = resolveTitle(item);
    if (item.item_type === "section") {
      const subtotals = layout.showSectionSubtotals || isKitSection(item);
      const totals = sectionTotalsById[item.id] ?? EMPTY_SECTION_TOTALS;
      result.push({
        kind: "section",
        depth,
        title,
        number: layout.showNumbering ? numberingById[item.id] || null : null,
        prices: layout.priceMode === "unit_and_total" ? ["-"]
          : layout.priceMode === "fo_mo_and_total" ? [
            subtotals ? formatCurrency(totals.foTotalCents, currency) : null,
            subtotals ? formatCurrency(totals.moTotalCents, currency) : null,
          ] : [],
        total: subtotals ? formatCurrency(totals.totalHtCents, currency) : null,
      });
      continue;
    }

    // D7, D9: a v3 line prints the catalogue unit and gross amounts, or its
    // status in place of the amount if the line was not priced.
    const v3 = v3LinesById?.[item.id];
    const unpriced = v3 && v3.pricingStatus !== "priced";
    const split = lineSplitsById[item.id];
    const amount = (cents: number) => unpriced ? "-" : formatCurrency(cents, currency);
    result.push({
      kind: "line",
      depth,
      title: isPoseOnlyLine(item) ? poseOnlyDesignation(title) : title,
      quantity: item.quantity !== null && Number.isFinite(item.quantity) ? QUANTITY_FORMAT.format(item.quantity) : "-",
      unit: v3 ? v3.unitLabel ?? "-" : item.description?.trim() || "-",
      prices: layout.priceMode === "unit_and_total"
        ? [amount(lineUnitPriceHtById[item.id] ?? item.pu_ht_cents ?? 0)]
        : layout.priceMode === "fo_mo_and_total"
          ? [amount(split?.foTotalCents ?? item.line_total_ht_cents ?? 0), amount(split?.moTotalCents ?? 0)]
          : [],
      total: unpriced ? ESTIMATE_V3_STATUS_DOCUMENT_LABELS[v3.pricingStatus]
        : formatCurrency(split?.totalHtCents ?? item.line_total_ht_cents ?? 0, currency),
    });
  }
  return result;
}

export function EstimateDocumentTableRows(props: EstimateDocumentTableRowsProps) {
  return <EstimateDocumentRows rows={estimateDocumentRowText(props)} density={props.layout.density} />;
}
