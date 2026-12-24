"use client";

import type { TableDensity } from "@/components/data-table/table-density";
import type { ProductRecord } from "@/components/products/ProductFormModal";
import { hasReferencePrice, type ProductView } from "@/components/products/product-view";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { frenchDateOnly } from "@/lib/date-only";
import { formatEUR } from "@/lib/money";
import { displayUnit } from "@/lib/units/display";
import { cn } from "@/lib/utils";

function referencePriceSourceLabel(product: ProductView) {
  if (product.reference_price_validation_id) {
    return `Référence validée · pour ${product.reference_quantity} ${displayUnit(product.unit) || "u"}`;
  }
  if (product.unit_price_cents === 0) return "À définir à partir des offres";
  if (!product._referencePriceSourceOrderId) return "Saisie interne";

  const source = [
    product._referencePriceSourceSupplierName,
    product._referencePriceSourceOrderReference,
    frenchDateOnly(product._referencePriceSourceDate) ?? product._referencePriceSourceDate ?? "",
  ].filter(Boolean);

  return `Dernier achat confirmé${source.length > 0 ? ` · ${source.join(" · ")}` : ""}`;
}

/** The dash, named for assistive technologies. */
function MissingPrice() {
  return (
    <>
      <span className="sr-only">Prix manquant</span>
      <span aria-hidden="true" className="font-normal text-muted-foreground">—</span>
    </>
  );
}

/** On touch, a target of 44 px past the word's edges: the row keeps its height. */
const TOUCH_AREA = "relative pointer-coarse:after:absolute pointer-coarse:after:-inset-x-2 pointer-coarse:after:-inset-y-3.5 pointer-coarse:after:content-['']";

type ProductPriceCellProps = {
  product: ProductView;
  density: TableDensity;
  onReviewPrice: (product: ProductRecord) => void;
  /** Extra classes of the comfortable source line (a minimum width when the table scrolls sideways). */
  sourceClassName?: string;
};

/**
 * The « Prix de référence » cell: the article's reference price (a dash when missing), its source and « Examiner ».
 * Comfortable: the price, its source and the review link each on a line. Compact: on one line the price and, when
 * there is one, its source (« 5,44 € · Saisie interne »), then « Examiner »; the source is also the description of
 * the review button. Supplier tariffs are on the tarifs page.
 */
export function ProductPriceCell({ product, density, onReviewPrice, sourceClassName }: ProductPriceCellProps) {
  const priced = hasReferencePrice(product);
  const source = referencePriceSourceLabel(product);

  if (density === "compact") {
    return (
      <div className="flex items-baseline justify-end gap-2 whitespace-nowrap">
        <span className="font-mono text-xs font-semibold text-foreground sm:text-sm">
          {priced ? formatEUR(product.unit_price_cents) : <MissingPrice />}
          {priced ? (
            <span className="ml-1 text-micro font-normal text-muted-foreground sm:text-xs">/{displayUnit(product.unit) || "u"}</span>
          ) : null}
        </span>
        {priced ? (
          <span className="hidden max-w-[28ch] truncate text-xs text-muted-foreground md:inline" title={source}>
            {source}
          </span>
        ) : null}
        <Tooltip type="description">
          <TooltipTrigger
            render={
              <Button
                variant="link"
                size="xs"
                className={cn("h-auto text-xs underline", TOUCH_AREA)}
                aria-label={`Examiner le prix de ${product.designation}`}
                onClick={() => onReviewPrice(product)}
              />
            }
          >
            Examiner
          </TooltipTrigger>
          <TooltipContent side="left">
            {`${source}.`}
          </TooltipContent>
        </Tooltip>
      </div>
    );
  }

  return (
    <>
      <div className="font-mono text-xs font-semibold text-foreground sm:whitespace-nowrap sm:text-sm">
        {priced ? formatEUR(product.unit_price_cents) : <MissingPrice />}
        {priced ? (
          <span className="ml-1 text-micro font-normal text-muted-foreground sm:text-xs">
            /{displayUnit(product.unit) || "u"}
          </span>
        ) : null}
      </div>
      {priced ? (
        <div className={cn("mt-1 hidden text-xs text-muted-foreground md:block", sourceClassName)}>
          {source}
        </div>
      ) : null}
      <Tooltip type="description">
        <TooltipTrigger
          render={
            <Button
              variant="link"
              size="xs"
              className={cn("mt-1 h-auto text-xs underline", TOUCH_AREA)}
              aria-label={`Examiner le prix de ${product.designation}`}
              onClick={() => onReviewPrice(product)}
            />
          }
        >
          Examiner
        </TooltipTrigger>
        <TooltipContent side="left">{`${source}.`}</TooltipContent>
      </Tooltip>
    </>
  );
}
