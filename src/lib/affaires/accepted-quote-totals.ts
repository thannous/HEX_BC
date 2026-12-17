import { quoteCents } from "./accepted-quote";

type PrintedAmount = { cents: number; source: string };
export type PrintedQuoteTotals = { discount?: PrintedAmount; sold?: PrintedAmount };

const netHt = /^(?:(?:total(?: general)?|montant|prix) (?:ht (?:net|apres remise)|(?:net|apres remise) ht)|net (?:a payer )?ht)$/u;
const grossHt = /^(?:(?:total general|montant total|prix total) ht(?: avant remise)?|(?:total|montant|prix) ht avant remise)$/u;
const discountLabel = /^remise (?:globale|commerciale|exceptionnelle)(?: (?:exceptionnelle|ht))*$/u;

function uniqueAmount(amounts: PrintedAmount[]) {
  return amounts.length && amounts.every(amount => amount.cents === amounts[0].cents) ? amounts[0] : undefined;
}

export function readPrintedQuoteTotals(pages: { cells: string[] }[][]): PrintedQuoteTotals {
  const discounts: PrintedAmount[] = [];
  const net: PrintedAmount[] = [];
  const gross: PrintedAmount[] = [];
  const summaries: PrintedAmount[] = [];
  let discountMentioned = false;
  let beforeDiscount = false;
  for (const [page, lines] of pages.entries()) {
    let summary = -Infinity;
    for (const [index, { cells }] of lines.entries()) {
      const label = (cells[0] ?? "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
        .replace(/t\.?t\.?c\.?/gu, "ttc").replace(/h\.\s*t\.?/gu, "ht").replace(/\s*:\s*$/u, "").trim();
      if (label === "recapitulatif financier") summary = index;
      discountMentioned ||= /^(?:remise|rabais|ristourne)\b/u.test(label);
      beforeDiscount ||= /\bavant remise$/u.test(label);
      if (cells.length !== 2 || !/(?:€|\bEUR)$/iu.test(cells[1].trim())) continue;
      const value = cells[1].replace(/\s*(?:€|EUR)\s*$/iu, "");
      const cents = quoteCents(discountLabel.test(label) ? value.replace(/^[-−]\s*/u, "") : value);
      if (cents === null) continue;
      const amount = { cents, source: `P. ${page + 1} · ligne ${index + 1}` };
      if (discountLabel.test(label)) discounts.push(amount);
      else if (netHt.test(label)) net.push(amount);
      else if (label === "prix ht" && index - summary <= 4) summaries.push(amount);
      else if (grossHt.test(label)) gross.push(amount);
    }
  }
  const discount = uniqueAmount(discounts);
  const grossAmount = uniqueAmount(gross);
  const summaryAmount = uniqueAmount(summaries);
  let sold = uniqueAmount(net);
  if ((discountMentioned && !discount) || (discount && gross.length && !grossAmount) || (net.length && !sold)) return {};
  if (!net.length && (discountMentioned || beforeDiscount)) {
    if (summaryAmount && discount && grossAmount && grossAmount.cents - discount.cents === summaryAmount.cents) sold = summaryAmount;
  } else if (!net.length) {
    if (!summaryAmount || !grossAmount || summaryAmount.cents === grossAmount.cents) sold = summaries.length ? summaryAmount : grossAmount;
  }
  if (sold && discount && grossAmount && grossAmount.cents - discount.cents !== sold.cents) return {};
  if (sold && beforeDiscount && !discount && grossAmount && grossAmount.cents !== sold.cents) return {};
  return { discount, sold: sold && sold.cents > 0 ? sold : undefined };
}
