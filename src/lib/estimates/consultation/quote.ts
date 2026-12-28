import Decimal from "decimal.js";
import { offerCents, packMatches, type Batch, type Recipient } from "./drafts";

export type QuoteLine = { position: string; text: string };

export function quoteLines(pages: string[], pdf: boolean) {
  const lines: QuoteLine[] = [];
  for (const [page, text] of pages.entries()) {
    for (const [row, value] of text.split(/\r?\n/).entries()) {
      if (!value.trim()) continue;
      if (lines.length >= 5000) return { lines, limited: true };
      lines.push({ position: (pdf ? "p. " + (page + 1) + " · " : "") + "L" + (row + 1), text: value.trim() });
    }
  }
  return { lines, limited: false };
}

// Suggest an explicit net unit price only. Neither the last amount on a line
// nor a total divided by a quantity proves the supplier's price per unit.
export function suggestQuoteLine(text: string, batch: Batch, recipient: Recipient) {
  const markers = text.match(/\bA\d{3,}\b/g);
  const target = markers?.length === 1 ? batch.lines.findIndex((line, i) =>
    line.marker === markers[0] && !recipient.articles[i].price && !recipient.articles[i].excluded) : -1;
  const price = text.match(/\bP\.?\s*U\.?\s*(?:net\s*)?HT\s*[:=]?\s*(\d+(?:[,.]\d{1,2})?)(?:\s*€|\s*EUR)?$/iu)?.[1];
  return { target, price: price && offerCents(price) && batch.currency === "EUR" && !/(?:TTC|%|[$£]|\b(?:CHF|GBP|USD)\b)/iu.test(text)
    ? price.replace(".", ",") : "" };
}

export function offerSummary(batch: Batch, r: Recipient) {
  let total = new Decimal(0), answered = 0, requested = 0;
  let comparable = (r.kind ?? "supply") === "supply";
  for (const [i, article] of r.articles.entries()) {
    const line = batch.lines[i];
    if (article.excluded || article.unitOnly || article.title !== line.title || article.details !== line.details ||
      article.ref || line.provisional || !packMatches(line.quantity, article.pack)) comparable = false;
    if (article.excluded) continue;
    requested++;
    const cents = offerCents(article.price);
    if (!cents) continue;
    answered++;
    total = total.plus(new Decimal(cents).mul(line.quantity).round());
  }
  return { answered, requested, total: comparable && requested && answered === requested &&
    total.lte(Number.MAX_SAFE_INTEGER) ? total.toNumber() : null };
}
