import { readFoPriceOrigin } from "../fo-price-origin";
import type { Item } from "./needs";

export function sourceIdentity(item: Item) {
  return JSON.stringify([item.id, item.version_id, item.parent_id, item.line_nature, item.pricing_status,
    item.title, item.description, item.quantity, item.unit_code, item.product_id,
    item.selected_supplier_price_id, item.unit_price_ht_cents, readFoPriceOrigin(item.fo_price_origin)]);
}
