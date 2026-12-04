import { foldWords } from "@/lib/text/fold";

export const SUPPLIER_PDF_CURRENCIES = ["EUR", "USD", "CHF", "GBP", "CAD", "JPY", "CNY", "SEK", "NOK", "DKK", "AUD"] as const;
const currencyLabels = new Set([...SUPPLIER_PDF_CURRENCIES.map((code) => code.toLowerCase()), "euro", "euros"]);

const supplierHeaders = {
  reference: ["reference", "ref", "sku", "code article", "reference fournisseur"],
  designation: ["designation", "description", "libelle", "article", "produit", "ouvrage"],
  unit: ["unite", "unite achat", "unite du prix", "udm", "u"],
  price: ["pu ht", "p u ht", "prix ht", "prix unitaire ht", "tarif ht", "tarif unitaire ht"],
  currency: ["devise", "monnaie", "currency"],
  date: ["date", "date tarif", "date prix", "date d effet", "valable a partir du", "applicable au"],
};

export type SupplierPdfColumn = keyof typeof supplierHeaders;

export function supplierPdfColumn(raw: string): SupplierPdfColumn | null {
  const label = foldWords(raw).replace(/\bh t\b/gu, "ht");
  for (const [column, labels] of Object.entries(supplierHeaders)) {
    if (labels.includes(label) || (column === "price" && labels.some((heading) => label.startsWith(heading + " ")
      && currencyLabels.has(label.slice(heading.length + 1))))) return column as SupplierPdfColumn;
  }
  return null;
}
