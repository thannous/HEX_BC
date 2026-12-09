"use client";

import type { ProductRecord } from "@/components/products/ProductFormModal";
import type { ProductsTableDensity } from "@/components/products/products-table-density";
import type { ProductView } from "@/components/products/product-view";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatEUR } from "@/lib/money";
import { cn } from "@/lib/utils";

function formatDateOnly(value: string | null) {
  const match = value?.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return value ?? "";
  return `${match[3]}/${match[2]}/${match[1]}`;
}

function referencePriceSourceLabel(product: ProductView) {
  if (product.reference_price_validation_id) {
    return `Référence validée · pour ${product.reference_quantity} ${product.unit || "u"}`;
  }
  if (product.unit_price_cents === 0) return "À définir à partir des offres";
  if (!product._referencePriceSourceOrderId) return "Saisie interne";

  const source = [
    product._referencePriceSourceSupplierName,
    product._referencePriceSourceOrderReference,
    formatDateOnly(product._referencePriceSourceDate),
  ].filter(Boolean);

  return `Dernier achat confirmé${source.length > 0 ? ` · ${source.join(" · ")}` : ""}`;
}

type ProductPriceCellProps = {
  product: ProductView;
  density: ProductsTableDensity;
  onReviewPrice: (product: ProductRecord) => void;
  /** Extra classes of the comfortable source line (a minimum width when the table scrolls sideways). */
  sourceClassName?: string;
};

/**
 * The « Prix de référence » cell: the article's reference price (or « Prix manquant »), its source and « Examiner ».
 * Comfortable: the price, its source and the review link each on a line. Compact: on one line the price and, when
 * there is one, its source (« 5,44 € · Saisie interne »), then « Examiner »; the source is also the description of
 * the review button. Supplier tariffs are on the tarifs page.
 */
export function ProductPriceCell({ product, density, onReviewPrice, sourceClassName }: ProductPriceCellProps) {
  const hasReferencePrice = product.unit_price_cents !== 0 || Boolean(product.reference_price_validation_id);
  const source = referencePriceSourceLabel(product);

  if (density === "compact") {
    return (
      <div className="flex items-baseline justify-end gap-2 whitespace-nowrap">
        <span className="font-mono text-xs font-semibold text-foreground sm:text-sm">
          {hasReferencePrice ? formatEUR(product.unit_price_cents) : "Prix manquant"}
          {hasReferencePrice ? (
            <span className="ml-1 text-micro font-normal text-muted-foreground sm:text-xs">/{product.unit || "u"}</span>
          ) : null}
        </span>
        {hasReferencePrice ? (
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
                className="h-auto text-xs underline"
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
        {hasReferencePrice ? formatEUR(product.unit_price_cents) : "Prix manquant"}
        {hasReferencePrice ? (
          <span className="ml-1 text-micro font-normal text-muted-foreground sm:text-xs">
            /{product.unit || "u"}
          </span>
        ) : null}
      </div>
      <div className={cn("mt-1 hidden text-xs text-muted-foreground md:block", sourceClassName)}>
        {source}
      </div>
      <Button
        variant="link"
        size="xs"
        className="mt-1 h-auto whitespace-normal text-right text-xs underline sm:whitespace-nowrap"
        aria-label={`Examiner le prix de ${product.designation}`}
        onClick={() => onReviewPrice(product)}
      >
        Examiner le prix
      </Button>
    </>
  );
}
