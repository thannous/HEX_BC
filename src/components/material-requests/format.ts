import { PARIS_DAY_FORMAT } from "@/lib/format/fr";
import { MATERIAL_REQUEST_FILE_MAX_BYTES, MATERIAL_REQUEST_MAX_FILES } from "@/lib/material-requests/contracts";
import { MATERIAL_REQUEST_QUOTE_MAX_FILES } from "@/lib/material-requests/quote-contracts";
import { formatEUR } from "@/lib/money";
import type { PurchaseOrderPricePer } from "@/lib/purchase-orders/line-kinds";
import { isValidOrderQuantity, orderQuantityToMilliunits } from "@/lib/purchase-orders/quantities";

/** « 2026-11-12 » → « 12/11/2026 », without a time zone in the way. */
export function formatDateOnly(value: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
  return match ? `${match[3]}/${match[2]}/${match[1]}` : "";
}

// How a line is named outside its row is shared with what the server answers.
export { lineNamesLabel, linesSubject, lineTitle } from "@/lib/material-requests/line-names";

export function formatQuantity(quantity: number | null): string {
  return quantity === null ? "" : String(quantity).replace(".", ",");
}

/** The anchor of « Coût des fournitures » on the purchasing page of an affaire: a link may open the page on it. */
export const SUPPLY_COST_ANCHOR = "cout-des-fournitures";

export function materialRequestsHref(projectId: string): string {
  return `/dashboard/affaires/${projectId}/demandes-materiel`;
}

export function materialRequestHref(projectId: string, requestId: string): string {
  return `${materialRequestsHref(projectId)}/${requestId}`;
}

/** Refuses on the spot what the server would refuse after a long upload. */
export function checkOriginalSelection(files: readonly File[], alreadyThere: number): string | null {
  if (alreadyThere + files.length > MATERIAL_REQUEST_MAX_FILES) {
    return `${MATERIAL_REQUEST_MAX_FILES} pièces jointes au plus par demande.`;
  }
  const tooBig = files.find((file) => file.size > MATERIAL_REQUEST_FILE_MAX_BYTES);
  return tooBig ? `« ${tooBig.name} » dépasse 20 Mo.` : null;
}

/** The same check for the files of a quote (TI-691): a PDF or photographed pages. */
export function checkQuoteFileSelection(files: readonly File[], alreadyThere: number): string | null {
  if (alreadyThere + files.length > MATERIAL_REQUEST_QUOTE_MAX_FILES) {
    return `${MATERIAL_REQUEST_QUOTE_MAX_FILES} pièces au plus par devis.`;
  }
  const tooBig = files.find((file) => file.size > MATERIAL_REQUEST_FILE_MAX_BYTES);
  return tooBig ? `« ${tooBig.name} » dépasse 20 Mo.` : null;
}

/** « 1 000 » with a no-break space: « les 1 000 » never breaks across two lines. */
export function formatPricePer(per: PurchaseOrderPricePer): string {
  return per === 1000 ? "1 000" : String(per);
}

/** « 11,50 € », or « 3,40 € les 100 » for a price given for several units. */
export function formatQuotedPrice(cents: number, per: PurchaseOrderPricePer): string {
  return per === 1 ? formatEUR(cents) : `${formatEUR(cents)} les ${formatPricePer(per)}`;
}

/**
 * Quantity × price ÷ the units the price is for, rounded half up to the cent, on exact integers (the quantity in
 * thousandths, as orders count it). Null when the quantity or the price is not known.
 */
export function quotedAmountCents(
  quantity: number | null,
  cents: number | null,
  per: PurchaseOrderPricePer,
): number | null {
  if (quantity === null || cents === null || !isValidOrderQuantity(quantity)) return null;
  const divisor = BigInt(1000 * per);
  return Number((orderQuantityToMilliunits(quantity) * BigInt(cents) + divisor / BigInt(2)) / divisor);
}

/**
 * What a request line in a purchase order says of it (TI-691), in the words of the supply cost: a draft or a sent order
 * is not ordered yet, a confirmed one is; a canceled order holds no line (null).
 */
const ORDERED_LINE_MARKS: Record<string, string | null> = {
  draft: "Brouillon de bon",
  sent: "Bon envoyé",
  confirmed: "Commandé",
  received: "Reçu",
  canceled: null,
};

export function orderedLineMark(status: string, reference: string): string | null {
  const mark = Object.hasOwn(ORDERED_LINE_MARKS, status) ? ORDERED_LINE_MARKS[status] : "Bon de commande";
  return mark ? `${mark} : ${reference}` : null;
}

export function purchaseOrderHref(orderId: string): string {
  return `/dashboard/orders/${encodeURIComponent(orderId)}`;
}

/** A moment recorded by the server, as the day it was in France (« 12/11/2026 »). */
export function formatDay(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : PARIS_DAY_FORMAT.format(date);
}
