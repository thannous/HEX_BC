import { formatDecimalInput } from "@/lib/numeric-input/parsers";
import {
  applicableUsualPackaging,
  exactPackagingCount,
  packagingCountText,
  packagingRounding,
  type MaterialRequestUsualPackaging,
} from "@/lib/material-requests/usual-packaging";

export type OnlineBasketArticle = {
  designation: string;
  reference: string | null;
  quantity: number;
  unit: string | null;
  productUrl: string | null;
  packaging: MaterialRequestUsualPackaging | null;
};

function supplierProductUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

export function prepareOnlineBasket(articles: readonly OnlineBasketArticle[]) {
  let rounded = false;
  const lines = articles.map((article) => {
    const packaging = applicableUsualPackaging(article, article.packaging);
    const rounding = packaging ? packagingRounding(article.quantity, packaging) : null;
    if (rounding) rounded = true;
    const orderedQuantity = rounding?.quantity ?? article.quantity;
    const quantity = [formatDecimalInput(orderedQuantity), article.unit].filter(Boolean).join(" ");
    const packCount = packaging ? exactPackagingCount(orderedQuantity, packaging) : null;
    const details = packCount !== null && packaging ? `${quantity} (${packagingCountText(packCount, packaging)})` : quantity;
    const articleLabel = article.reference ? `${article.designation} · Réf. ${article.reference}` : article.designation;
    const url = supplierProductUrl(article.productUrl);
    const requested = rounding ? [formatDecimalInput(article.quantity), article.unit].filter(Boolean).join(" ") : null;
    return {
      copied: [`- ${articleLabel} · ${details}`, url ? `  ${url}` : null].filter(Boolean).join("\n"),
      rounding: requested ? { article: articleLabel, requested, ordered: quantity } : null,
    };
  });
  return { text: lines.map((line) => line.copied).join("\n"), rounded,
    roundings: lines.flatMap((line) => line.rounding ? [line.rounding] : []) };
}
