import { offerTextFor } from "@/lib/estimates/document-copy";
import { isKitSection, kitComponentIds } from "@/lib/estimates/kit-presentation";
import {
  EMPTY_SECTION_TOTALS,
  type EstimateDocumentRow,
  type EstimateDocumentLineSplit,
  type EstimateDocumentV3Line,
  type EstimateItem,
} from "@/lib/estimates/prepare-estimate-document-data";
import { isPoseOnlyLine } from "@/lib/estimates/line-nature";
import { documentLine, type DocumentMention } from "@/lib/estimates/document-mention";
import { ESTIMATE_V3_STATUS_DOCUMENT_LABELS } from "@/lib/estimates/v3-document-presentation";
import { type SectionTotals } from "@/lib/estimate-calculations";
import {
  formatCurrency,
  type SupportedEstimateCurrency,
} from "@/lib/money";
import type { EstimatePdfLayoutOptions } from "@/lib/estimates/pdf-layout";
import { QUANTITY_FORMAT } from "@/lib/format/fr";

import { EstimateDocumentRows, type DocumentColumns } from "./EstimateDocumentRows";

/** Only text printed in the chosen layout crosses the server/client boundary.
 * No item records, internal rates, or hidden columns are needed for hydration. */
type Prices = [] | [unit: string] | [fo: string | null, mo: string | null];
export type DocumentRowText = {
  depth: number;
  title: string;
  prices: Prices;
  total: string | null;
} & (
  | { kind: "section"; number: string | null }
  | { kind: "line"; quantity: string; unit: string; mention?: DocumentMention }
);

type EstimateDocumentTableRowsProps = {
  templateA?: boolean;
  rows: EstimateDocumentRow[];
  numberingById: Record<string, string>;
  sectionTotalsById: Record<string, SectionTotals>;
  lineSplitsById: Record<string, EstimateDocumentLineSplit>;
  lineUnitPriceHtById: Record<string, number>;
  currency: SupportedEstimateCurrency;
  layout: EstimatePdfLayoutOptions;
  /** Lot 2, sous-lot 2.7 : lignes d'un document v3 (unité du référentiel, brut, statut). */
  v3LinesById?: Record<string, EstimateDocumentV3Line>;
  includedKits?: ReadonlySet<string>;
};

function resolveTitle(item: EstimateItem) {
  const title = item.title?.trim();
  return title || "Sans titre";
}

/** Resolve kits, amounts and labels before rendering. React can now stream a list
 * of visible values instead of a second tree of every cell and its attributes. */
export function estimateDocumentRowText({
  templateA,
  rows,
  numberingById,
  sectionTotalsById,
  lineSplitsById,
  lineUnitPriceHtById,
  currency,
  layout,
  v3LinesById,
  includedKits,
}: EstimateDocumentTableRowsProps): DocumentRowText[] {
  const offerText = offerTextFor(templateA);
  const hidden = kitComponentIds(rows.map(row => row.item));
  const result: DocumentRowText[] = [];
  for (const { item, depth } of rows) {
    if (hidden.has(item.id)) continue;
    const title = resolveTitle(item);
    if (item.item_type === "section") {
      const included = includedKits?.has(item.id);
      const subtotals = layout.showSectionSubtotals || isKitSection(item);
      const totals = sectionTotalsById[item.id] ?? EMPTY_SECTION_TOTALS;
      result.push({
        kind: "section",
        depth,
        title: offerText(title),
        number: layout.showNumbering ? numberingById[item.id] || null : null,
        prices: layout.priceMode === "unit_and_total" ? ["-"]
          : layout.priceMode === "fo_mo_and_total" ? included ? ["-", "-"] : [
            subtotals ? formatCurrency(totals.foTotalCents, currency) : null,
            subtotals ? formatCurrency(totals.moTotalCents, currency) : null,
          ] : [],
        total: included ? ESTIMATE_V3_STATUS_DOCUMENT_LABELS.included
          : subtotals ? formatCurrency(totals.totalHtCents, currency) : null,
      });
      continue;
    }

    // D7, D9: a v3 line prints the catalogue unit and gross amounts, or its
    // status in place of the amount if the line was not priced.
    const v3 = v3LinesById?.[item.id];
    const unpriced = v3 && v3.pricingStatus !== "priced";
    const line = documentLine(title, v3?.pricingStatus, isPoseOnlyLine(item));
    const split = lineSplitsById[item.id];
    const amount = (cents: number) => unpriced ? line.emptyCell : formatCurrency(cents, currency);
    result.push({
      kind: "line",
      depth,
      title: offerText(line.title),
      mention: line.mention,
      quantity: item.quantity !== null && Number.isFinite(item.quantity) ? QUANTITY_FORMAT.format(item.quantity) : line.emptyCell,
      unit: v3 ? v3.unitLabel ?? line.emptyCell : item.description?.trim() || "-",
      prices: layout.priceMode === "unit_and_total"
        ? [amount(lineUnitPriceHtById[item.id] ?? item.pu_ht_cents ?? 0)]
        : layout.priceMode === "fo_mo_and_total"
          ? [amount(split?.foTotalCents ?? item.line_total_ht_cents ?? 0), amount(split?.moTotalCents ?? 0)]
          : [],
      total: unpriced ? line.unpricedTotal
        : formatCurrency(split?.totalHtCents ?? item.line_total_ht_cents ?? 0, currency),
    });
  }
  return result;
}

export function documentColumns(rows: readonly DocumentRowText[]): DocumentColumns {
  const columns: DocumentColumns = {
    depth: [], title: [], quantity: [], unit: [], total: [], sections: {}, mentions: {},
    prices: (rows[0]?.prices ?? []).map(() => []),
  };
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    columns.depth.push(row.depth);
    columns.title.push(row.title);
    columns.total.push(row.total);
    if (row.kind === "section") {
      columns.sections[index] = { number: row.number };
      columns.quantity.push("-");
      columns.unit.push("-");
    } else {
      if (row.mention) columns.mentions[index] = row.mention;
      columns.quantity.push(row.quantity);
      columns.unit.push(row.unit);
    }
    for (let p = 0; p < row.prices.length; p++) columns.prices[p].push(row.prices[p]);
  }
  return columns;
}

// Once groups render independently, an off-screen price must never change
// the width of a visible column. Use only the formatted, visible strings.
function documentWidths(lines: readonly DocumentRowText[]): React.CSSProperties {
  let price = 0;
  let total = 0;
  let quantity = 0;
  let unit = 0;
  let depth = 0;
  for (const row of lines) {
    for (const amount of row.prices) price = Math.max(price, amount?.length ?? 0);
    total = Math.max(total, row.total?.length ?? 0);
    depth = Math.max(depth, row.depth);
    if (row.kind === "line") {
      quantity = Math.max(quantity, row.quantity.length);
      unit = Math.max(unit, row.unit.length);
    }
  }
  return {
    "--amount-columns": lines[0]?.prices.length ?? 0,
    "--price-length": price,
    "--total-length": total,
    "--quantity-length": quantity,
    "--unit-length": Math.min(unit, 10),
    "--indent": depth * 16 + "px",
  } as React.CSSProperties;
}

export function prepareDocumentTable(props: EstimateDocumentTableRowsProps, deferOffscreenRows = false) {
  const rows = estimateDocumentRowText(props);
  const grouped = deferOffscreenRows && rows.length >= 256;
  return {
    style: grouped ? documentWidths(rows) : undefined,
    body: <EstimateDocumentRows rows={documentColumns(rows)} density={props.layout.density} grouped={grouped} />,
  };
}
