import Decimal from "decimal.js";
import { z } from "zod";
import { normalizeMeasurementUnit } from "@/lib/units/normalize";
import { isValidDateOnly } from "@/lib/date-only";
import { maxPriceValidTo } from "@/lib/catalogue/price-validity";
import { areSupplierUnitsCompatible } from "../supplier-offer-units";
import { basisOf, offerCents, packMatches, pricedAsRequested, type Batch } from "./drafts";
import type { Need } from "./needs";

export type Part = {
  assembly_id: string;
  product_id: string | null;
  default_quantity: number | null;
  title: string;
  unit: string | null;
  cost_type: string;
};
export type Edge = { parent_assembly_id: string; child_assembly_id: string; quantity: number };
export type Root = { id: string; quantity: number };

// Union of selected roots. Repeated paths inside the composition are real quantities.
export function materialList(roots: Root[], parts: Part[], members: Edge[]) {
  const edges = Map.groupBy(members, (m) => m.parent_assembly_id);
  const items = Map.groupBy(parts, (p) => p.assembly_id);
  const nested = new Set(members.map((m) => m.child_assembly_id));
  const order: string[] = [],
    visiting = new Set<string>(),
    seen = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) throw new Error("Composition circulaire.");
    if (seen.has(id)) return;
    visiting.add(id);
    for (const edge of edges.get(id) ?? []) visit(edge.child_assembly_id);
    visiting.delete(id);
    seen.add(id);
    order.push(id);
  }
  const weights = new Map<string, Decimal>();
  for (const root of roots) {
    visit(root.id);
    if (!nested.has(root.id)) weights.set(root.id, new Decimal(root.quantity));
  }
  const totals = new Map<string, Decimal>();
  const issues = new Set<string>();
  const units = new Map<string, Set<string>>();
  for (const id of order.reverse()) {
    const weight = weights.get(id) ?? new Decimal(0);
    for (const edge of edges.get(id) ?? []) {
      const prior = weights.get(edge.child_assembly_id) ?? new Decimal(0);
      weights.set(edge.child_assembly_id, prior.plus(weight.mul(edge.quantity)));
    }
    for (const line of items.get(id) ?? []) {
      if (line.cost_type === "labor" || line.default_quantity === 0 || weight.lte(0)) continue;
      const key = line.product_id;
      if (!key || !line.default_quantity || line.default_quantity < 0 || !line.unit) {
        issues.add(line.title);
        continue;
      }
      const list = units.get(key) ?? new Set<string>();
      units.set(key, list.add(line.unit));
      totals.set(key, (totals.get(key) ?? new Decimal(0)).plus(weight.mul(line.default_quantity)));
    }
  }
  return { totals, units, issues, included: roots.filter((r) => nested.has(r.id)).map((r) => r.id) };
}

export type Article = {
  id: string;
  reference: string | null;
  designation: string;
  unit: string;
  details: string;
  transport: string | null;
  price: number | null;
  old: boolean;
  revision: string;
  quantity: number;
};
export type Book = {
  articles: Article[];
  sellers: { id: string; name: string }[];
  links: {
    product_id: string;
    supplier_id: string;
    is_active: boolean;
    supplier_sku: string | null;
    reference_needs_review: boolean;
  }[];
  admin: boolean;
};

export const tariffSchema = z
  .object({
    transport: z.enum(["included", "excluded"]).optional(),
    product: z.uuid(),
    revision: z.string(),
    supplier: z.uuid(),
    date: z.iso.date(),
    until: z.iso.date().optional(),
    sku: z.string().trim().min(1).max(120),
    label: z.string().trim().max(240),
    net: z.number().int().positive().max(2147483647),
    quantity: z.number().positive().lt(1e9),
    lot: z.boolean(),
    pack: z.number().positive().lt(1e9),
    unit: z.string().min(1),
    document: z.string().trim().max(120),
    gross: z.string().max(30),
    discount: z.string().max(30),
    reusable: z.literal(true),
  })
  .strict();
export type Tariff = z.infer<typeof tariffSchema>;

// A minimum is measured in article units. A pack is sold and billed as
// one whole purchase unit, even when the quote gives only a net per article.
export function tariffPurchase(t: Tariff) {
  if (!t.lot)
    return {
      price: { unit: t.unit, min_quantity: t.pack, unit_price_cents: t.net },
      conversion: null,
    };
  const code = normalizeMeasurementUnit(t.unit).unitCode;
  const amount = new Decimal(t.pack).mul(t.net);
  if (!code || t.pack >= 100_000_000 || !amount.isInteger() || amount.gt(2147483647)) return null;
  return {
    price: { unit: "lot de " + t.pack + " " + code, min_quantity: 1, unit_price_cents: amount.toNumber() },
    conversion: {
      estimate_unit_code: code,
      estimate_units_per_purchase_unit: t.pack,
      purchase_rounding: "ceil" as const,
    },
  };
}

export function productOf(line: Batch["lines"][number], needs?: Need[]) {
  if (!needs) return line.key;
  const need = needs.find((n) => n.key === line.key);
  if (need?.kind === "Hors catalogue") {
    // A changed binding must never route an older response to another article.
    return !line.lines.length && !need.lines.length && line.basis === basisOf(need) &&
      line.title === need.title && line.unit === need.unit ? need.catalogue?.id : undefined;
  }
  if (
    !need ||
    need.kind === "Kit" ||
    need.issue ||
    !need.lines.length ||
    need.lines.some((l, i) => line.lines[i] !== l.id) ||
    need.lines.length !== line.lines.length
  )
    return;
  const ids = new Set(need.lines.map((l) => l.productId));
  return ids.size === 1 ? (need.lines[0].productId ?? undefined) : undefined;
}

/** What a request states about an article. Validating a price changes the article's revision, not this. */
export const articleBasis = (a: Article) => JSON.stringify([a.reference, a.designation, a.unit, a.details]);

/** The current unit price of a need. A kit, or lines at different prices, is weighted by the quantities of its lines. */
export function estimatePrice(need: Need | undefined) {
  if (!need?.lines.length || need.lines.some((l) => l.cost.cents == null)) return null;
  const [{ cost }] = need.lines;
  if (need.kind !== "Kit" && need.lines.every((l) => l.cost.cents === cost.cents)) return cost.cents;
  if (!need.estimate || need.lines.some((l) => l.quantity == null)) return null;
  return need.lines
    .reduce((sum, l) => sum.plus(new Decimal(l.cost.cents!).mul(l.quantity!)), new Decimal(0))
    .div(need.estimate)
    .toNumber();
}

const sellerKey = (name: string) => name.trim().toLocaleLowerCase("fr");
// The screens look up a supplier for each line and each option. A loaded directory is never mutated.
const sellerIndexes = new WeakMap<Book["sellers"], Map<string, Book["sellers"]>>();

export function sellerFor(book: Book, name: string) {
  let index = sellerIndexes.get(book.sellers);
  if (!index) {
    index = Map.groupBy(book.sellers, (s) => sellerKey(s.name));
    sellerIndexes.set(book.sellers, index);
  }
  const matches = index.get(sellerKey(name));
  return matches?.length === 1 ? matches[0] : undefined;
}

export function evaluateOffer(batch: Batch, row: number, col: number, book: Book, today: string, needs?: Need[]) {
  const r = batch.recipients[col],
    a = r.articles[row],
    l = batch.lines[row];
  const id = productOf(l, needs);
  const product = book.articles.find((p) => p.id === id);
  const seller = sellerFor(book, r.supplier);
  const link = book.links.find((m) => m.supplier_id === seller?.id && m.product_id === id);
  const sku = (a.quoteRef || link?.supplier_sku || "").trim();
  const net = offerCents(a.price);
  const pack = a.pack ?? Math.min(1, l.quantity);
  const issue = a.excluded
    ? "Non demandé"
    : !net
      ? "Prix à saisir"
      : !isValidDateOnly(r.date) || r.date > today
        ? "Date à vérifier"
        : r.validUntil && (!isValidDateOnly(r.validUntil) || r.validUntil < today || r.validUntil < r.date)
          ? "Offre expirée ou date incorrecte"
          : !packMatches(l.quantity, a.pack)
            ? "Lot à vérifier"
            : !pricedAsRequested(l, a, r.kind) ||
                // A price per kit has no line of its own in the estimate.
                (needs && (l.quantity !== l.estimate || needs.find((n) => n.key === l.key)?.kind === "Kit"))
              ? "À rapprocher"
              : "";
  const catalogueIssue =
    issue ||
    (r.transport && !book.admin ? "Transport à enregistrer par un responsable" : "") ||
    (!(a.reusable ?? !needs)
      ? "Chantier seul"
      : !product?.unit || !l.unit || !areSupplierUnitsCompatible(product.unit, l.unit)
        ? "Article ou unité à rapprocher"
        : // A request saved before `articleBasis` holds the article's revision.
          !needs && articleBasis(product) !== l.basis && product.revision !== l.basis
          ? "Article modifié depuis la demande"
          : !seller || seller.id !== r.supplierId
            ? "Fournisseur à rapprocher"
            : !sku ||
                link?.is_active === false ||
                link?.reference_needs_review ||
                (link?.supplier_sku && link.supplier_sku.toLowerCase() !== sku.toLowerCase())
              ? "Référence à vérifier"
              : maxPriceValidTo(r.date) < (r.validUntil || today)
                ? "Validité à vérifier"
                : "");
  const parsed = tariffSchema.safeParse({
    product: id,
    revision: product?.revision,
    supplier: seller?.id,
    transport: r.transport,
    date: r.date,
    until: r.validUntil || undefined,
    document: r.reference,
    sku,
    label: a.articleName ?? "",
    net,
    quantity: l.quantity,
    lot: !!a.pack,
    pack,
    unit: product?.unit,
    gross: a.publicPrice ?? "",
    discount: a.discount ?? "",
    reusable: true,
  });
  const tariff = !catalogueIssue && parsed.success && tariffPurchase(parsed.data) ? parsed.data : null;
  const reason =
    catalogueIssue || (!parsed.success ? "Conditions à vérifier" : !tariff ? "Unité ou prix du lot à vérifier" : "");
  return {
    product,
    sku,
    net,
    pack,
    issue: needs ? issue : reason,
    reason,
    tariff,
  };
}

export function comparisonTotals(rows: { old: number | null; net: number; quantity: number }[]) {
  let total = 0,
    delta = 0,
    comparable = 0;
  for (const row of rows) {
    const amount = new Decimal(row.net).mul(row.quantity).round().toNumber();
    total += amount;
    if (row.old == null) continue;
    comparable++;
    delta += amount - new Decimal(row.old).mul(row.quantity).round().toNumber();
  }
  return { total, delta, comparable };
}
